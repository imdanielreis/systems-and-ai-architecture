import lab from "./lab.manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createTestSchema } from "../test-schema.js";
import { articleScenario } from "./index.js";
import account from "./models/postgres-account.js";
import { runBenchmarks } from "./benchmarks/debit-benchmark.js";
import database from "./infra/database-postgres.js";
import { simulateConcurrentWithdrawals } from "./services/withdrawal-simulator.js";

test("falha ao conectar cancela a barreira e desfaz os saques", { timeout: 2000 }, async (t) => {
  await createTestSchema(t, database);
  const pool = database.getPool(3);
  t.after(() => pool.end());
  const failure = new Error("conexão recusada");
  let calls = 0;
  const faultyPool = {
    query: pool.query.bind(pool),
    connect() {
      if (++calls === 2) return Promise.reject(failure);
      return pool.connect();
    },
  };

  await assert.rejects(simulateConcurrentWithdrawals({
    pool: faultyPool, strategy: "none", workers: 2, sync: true, thinkTimeMs: 0,
  }), (error) => error === failure);
  assert.equal(pool.idleCount, pool.totalCount);
  const { rows } = await pool.query("SELECT balance FROM accounts WHERE id = 1");
  assert.equal(Number(rows[0].balance), 1000);
});

test("pool pequeno interrompe o --sync sem deixar transações abertas", { timeout: 2000 }, async (t) => {
  await createTestSchema(t, database);
  const pool = database.getPool(1);
  t.after(() => pool.end());
  await assert.rejects(simulateConcurrentWithdrawals({
    pool, strategy: "none", workers: 2, sync: true, thinkTimeMs: 0, syncTimeoutMs: 100,
  }), /Tempo esgotado/);
  assert.equal(pool.idleCount, pool.totalCount);
  assert.equal(pool.waitingCount, 0);
});

test("sem lock, a barreira grava o saldo lido por todo mundo", async (t) => {
  await createTestSchema(t, database);
  const sim = await simulateConcurrentWithdrawals({
    strategy: "none",
    initialBalance: 100,
    withdrawAmount: 50,
    workers: 6,
    thinkTimeMs: 0,
    sync: true,
  });

  assert.equal(sim.approvedCount, 6);
  assert.equal(sim.actualBalance, 50);
  assert.equal(sim.finalVersion, 1);
  assert.equal(sim.hasAnomaly, true);
});

test("só os saques aprovados alteram o saldo e a versão", async (t) => {
  await createTestSchema(t, database);
  for (const strategy of ["pessimistic", "optimistic", "atomic"]) {
    await t.test(strategy, async () => {
      const sim = await simulateConcurrentWithdrawals({
        strategy,
        initialBalance: 125,
        withdrawAmount: 50,
        workers: 6,
        thinkTimeMs: 5,
      });

      assert.equal(sim.approvedCount, 2);
      assert.equal(sim.rejectedCount, 4);
      assert.equal(sim.actualBalance, 25);
      assert.equal(sim.finalVersion, 3);
      assert.equal(sim.hasAnomaly, false);
      assert.equal(
        sim.totalDurationMs,
        Math.max(...sim.workerResults.map((w) => w.endMs)),
      );
    });
  }
});

test("o timeout cancela o saque e fica restrito à transação", async (t) => {
  await createTestSchema(t, database);
  const pool = database.getPool(2);
  const holder = await pool.connect();
  try {
    await holder.query("INSERT INTO accounts (id, balance) VALUES (1, 100)");
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM accounts WHERE id = 1 FOR UPDATE");
    const before = await pool.query("SHOW lock_timeout");

    const debit = await account.runPessimisticDebit(pool, {
      accountId: 1,
      amount: 50,
      lockTimeoutMs: 50,
    });
    assert.equal(debit.timeout, true);
    assert.equal(debit.success, false);
    assert.deepEqual((await pool.query("SHOW lock_timeout")).rows, before.rows);
    const { rows } = await holder.query(
      "SELECT balance, version FROM accounts WHERE id = 1",
    );
    assert.equal(Number(rows[0].balance), 100);
    assert.equal(rows[0].version, 1);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    await pool.end();
  }
});

test("a primeira tentativa não entra na conta dos retries", async () => {
  for (const maxRetries of [0, 2]) {
    let updates = 0;
    const pool = {
      async query(sql) {
        if (sql.startsWith("SELECT"))
          return { rows: [{ balance: 100, version: updates + 1 }] };
        updates++;
        return { rowCount: 0 };
      },
    };

    const debit = await account.runOptimisticDebit(pool, {
      accountId: 1,
      amount: 50,
      maxRetries,
      backoff: true,
    });
    assert.equal(debit.conflict, true);
    assert.equal(debit.retries, maxRetries);
    assert.equal(updates, maxRetries + 1);
  }
});

test("o benchmark confere os saldos e versões de cada estratégia", async (t) => {
  await createTestSchema(t, database);
  const report = await runBenchmarks([
    {
      name: "Uma conta",
      accountCount: 1,
      thinkTimeMs: 0,
      workers: 3,
      opsPerWorker: 2,
      amount: 10,
    },
  ]);
  assert.equal(report.length, 4);
  for (const row of report) {
    assert.equal(row.sucessos, 6);
    assert.equal(row.saldoIntegro, true);
  }
});

test("os 50 pedidos do artigo preservam saldo e versão com proteção", async (t) => {
  await createTestSchema(t, database);
  assert.deepEqual(articleScenario, {
    initialBalance: 1000,
    withdrawAmount: 50,
    workers: 50,
    thinkTimeMs: 50,
  });
  for (const strategy of ["pessimistic", "optimistic", "atomic"]) {
    const result = await simulateConcurrentWithdrawals({
      ...articleScenario,
      strategy,
    });
    assert.equal(result.timeoutCount + result.conflictCount, 0, strategy);
    assert.equal(result.approvedCount, 20, strategy);
    assert.equal(result.rejectedCount, 30, strategy);
    assert.equal(result.actualBalance, 0, strategy);
    assert.equal(result.finalVersion, 21, strategy);
  }
});

test("a fila de saques mostra apenas as sessões da disputa", async (t) => {
  await createTestSchema(t, database);
  const pool = database.getPool(12);
  t.after(() => pool.end());
  const result = await lab.run(
    {
      strategy: "pessimistic",
      initialBalance: 1000,
      withdrawAmount: 10,
      workers: 10,
      thinkTimeMs: 80,
    },
    { pool },
  );
  const {
    pids,
    kind,
    snapshots: [sample],
  } = result.waitGraph;
  assert.equal(kind, "waits");
  assert.equal(pids.length, 10);
  assert.equal(sample.rows, result.pgLocksSnapshot);
  assert.ok(sample.rows.every((row) => pids.includes(row.pid)));
  assert.ok(sample.links.some((link) => link.blocked_by.length > 0));
  assert.ok(
    sample.links.every((link) =>
      link.blocked_by.every((pid) => pids.includes(pid)),
    ),
  );
  assert.deepEqual(sample.cycle, []);
});
