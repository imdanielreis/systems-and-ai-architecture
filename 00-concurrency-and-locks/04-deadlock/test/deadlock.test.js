import lab from "../lab.manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { withLab } from "../infra/database-postgres.js";
import {
  seedAccounts,
  balances,
  reconcile,
} from "../models/account-repository.js";
import { runScenario } from "../models/postgres-account.js";
import { runWithRetry } from "../models/retry-helper.js";
import { transfer } from "../models/transfer-strategies.js";
import { findCycle } from "../../shared/wait-for-graph.js";

test("grafo ramificado, ciclo e sessão fora do anel", () => {
  const rows = [
    { pid: 3, blocked_by: [1, 2] },
    { pid: 1, blocked_by: [2] },
  ];
  assert.deepEqual(findCycle(rows), []);
  rows.push({ pid: 2, blocked_by: [1] });
  assert.deepEqual(findCycle(rows), [1, 2, 1]);
});

test("o retry refaz a transação e para no limite", async () => {
  const calls = [];
  const client = { query: async (sql) => calls.push(sql) };
  const result = await runWithRetry(
    client,
    async () => {
      throw Object.assign(new Error(), { code: "40P01" });
    },
    { maxRetries: 2, maxDelayMs: 0 },
  );
  assert.equal(result.status, "DEADLOCK_EXHAUSTED");
  assert.equal(result.retries, 2);
  assert.equal(calls.filter((sql) => sql === "ROLLBACK").length, 3);
  assert.equal(calls.filter((sql) => sql.startsWith("BEGIN")).length, 3);
});

test("falha no ROLLBACK preserva o 40P01 e não tenta de novo", async () => {
  const result = await runWithRetry(
    {
      query: async (sql) => {
        if (sql === "ROLLBACK") {
          throw Object.assign(new Error("queda"), { code: "57P01" });
        }
      },
    },
    async () => {
      throw Object.assign(new Error("deadlock"), { code: "40P01" });
    },
    { maxRetries: 5, maxDelayMs: 0 },
  );
  assert.equal(result.status, "DEADLOCK_EXHAUSTED");
  assert.equal(result.code, "40P01");
  assert.equal(result.retries, 0);
  assert.equal(result.rollbackError.code, "57P01");
});

test("um CHECK diferente ou erro inesperado falha sem retry", async () => {
  for (const code of ["23514", "42P01"]) {
    const result = await runWithRetry({ query: async () => {} }, async () => {
      throw Object.assign(new Error(), { code, constraint: "outra" });
    });
    assert.equal(result.status, "ERROR");
    assert.equal(result.retries, 0);
  }
});

test("reconciliação detecta dinheiro enviado na direção errada", () => {
  const before = [
    { id: 1, cents: 100 },
    { id: 2, cents: 100 },
  ];
  const result = reconcile(
    before,
    [
      { id: 1, cents: 110 },
      { id: 2, cents: 90 },
    ],
    [{ from: 1, to: 2, cents: 10, status: "COMMITTED" }],
  );
  assert.ok(result.totalPreserved);
  assert.equal(result.reconciled, false);
});

test("as quatro estratégias rejeitam entradas inválidas e desfazem a primeira perna", async () => {
  await withLab(1, async ({ monitor, sessions }) => {
    await seedAccounts(monitor, 3);
    const before = await balances(monitor);
    for (const strategy of ["basic", "conditional", "separate", "single"]) {
      for (const [from, to, cents, status] of [
        [1, 1, 10, "INVALID_TRANSFER"],
        [1, 2, 0, "INVALID_TRANSFER"],
        [1, 2, -10, "INVALID_TRANSFER"],
        [1, 2, 1.5, "INVALID_TRANSFER"],
        [1, 999, 10, "ACCOUNT_NOT_FOUND"],
        [999, 1, 10, "ACCOUNT_NOT_FOUND"],
      ]) {
        const result = await transfer(
          sessions[0],
          { from, to, cents },
          { strategy, thinkTimeMs: 0 },
        );
        assert.equal(result.status, status);
        assert.equal(result.retries, 0);
        assert.deepEqual(await balances(monitor), before);
      }
    }
  });
});

test("duas suítes simultâneas usam contas independentes", async () => {
  const [ordered, independent] = await Promise.all([
    runScenario("1B"),
    runScenario("5B"),
  ]);
  assert.deepEqual(
    ordered.after.map((row) => row.cents),
    [14000, 6000, 10000],
  );
  assert.deepEqual(
    independent.after.map((row) => row.cents),
    [9000, 11000, 9000, 11000],
  );
  assert.equal(ordered.totalDeadlocks + independent.totalDeadlocks, 0);
});

for (const [id, expected, retries] of [
  ["1A", "COMMITTED", 1],
  ["1C", "DEADLOCK_EXHAUSTED", 0],
  ["4C", "CHECK_VIOLATION", 0],
  ["4D", "INSUFFICIENT_FUNDS", 0],
  ["5A", "COMMITTED", 1],
  ["6A", "LOCK_TIMEOUT", 0],
  ["6B", "DEADLOCK_EXHAUSTED", 0],
]) {
  test(`${id} retorna ${expected} e reconcilia os saldos`, async () => {
    const result = await runScenario(id);
    assert.equal(result.outcome, "OK");
    assert.ok(result.statuses[expected]);
    assert.equal(result.totalRetries, retries);
    assert.ok(
      result.reconciled && result.totalPreserved && !result.hasNegativeBalance,
    );
    if (id === "4C") assert.equal(result.results[0].code, "23514");
    if (id === "5A") assert.ok(result.snapshotsWithCycle > 0);
  });
}

test("no 5A Karla espera fora do ciclo entre Bruno e Alice", async () => {
  const { waitGraph } = await lab.run({
    scenario: "5A",
    thinkTimeMs: 100,
    monitorIntervalMs: 50,
  });
  assert.equal(waitGraph.kind, "waits");
  assert.deepEqual(waitGraph.names, ["Bruno", "Alice", "Karla"]);
  const [bruno, alice, karla] = waitGraph.pids;
  const sample = waitGraph.snapshots.find(
    ({ rows, cycle }) => cycle.length && rows.some((row) => row.pid === karla),
  );
  assert.ok(sample);
  assert.deepEqual(new Set(sample.cycle), new Set([bruno, alice]));
  assert.ok(
    sample.rows.find((row) => row.pid === karla).blocked_by.includes(bruno),
  );
});
