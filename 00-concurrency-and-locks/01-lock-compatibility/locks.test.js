import lab from "./lab.manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createTestSchema } from "../test-schema.js";
import database from "./infra/database-postgres.js";
import account from "./models/postgres-account.js";

test("dois INSERTs para a mesma chave", async (t) => {
  await createTestSchema(t, database);
  const run = (options) =>
    account.proveLockCompatibility({
      holdTimeMs: 300,
      lockTimeoutMs: 1000,
      silent: true,
      ...options,
    });

  const { conn1Pid, conn2Pid, pgLocksSnapshot, conn2Result } = await run();
  assert.equal(conn2Result.outcome, "CHAVE DUPLICADA");
  const waiting = pgLocksSnapshot.find(
    (row) => row.pid === conn2Pid && !row.granted,
  );
  assert.equal(waiting.mode, "ShareLock");
  assert.ok(waiting.blocked_by.includes(conn1Pid));
  assert.ok(
    pgLocksSnapshot.some(
      (row) =>
        row.pid === conn1Pid &&
        row.mode === "ExclusiveLock" &&
        row.transactionid === waiting.transactionid &&
        row.granted,
    ),
  );

  const released = await run({ rollback: true });
  assert.equal(released.conn2Result.outcome, "COMMIT");

  const timeout = await run({ holdTimeMs: 1500 });
  assert.equal(timeout.conn2Result.outcome, "LOCK TIMEOUT");
});

test("chaves distintas avançam juntas e updates da mesma linha esperam", async (t) => {
  await createTestSchema(t, database);
  const run = (scenario) =>
    account.proveLockCompatibility({
      scenario,
      holdTimeMs: 300,
      lockTimeoutMs: 1000,
      silent: true,
    });
  const inserts = await run("insert_different_pk");
  assert.equal(inserts.conn2Result.outcome, "COMMIT");
  assert.equal(
    inserts.pgLocksSnapshot.some((row) => !row.granted),
    false,
  );

  const updates = await run("update_same_row");
  assert.equal(updates.conn2Result.outcome, "COMMIT");
  assert.ok(
    updates.pgLocksSnapshot.some(
      (row) =>
        row.pid === updates.conn2Pid &&
        row.blocked_by.includes(updates.conn1Pid),
    ),
  );
  const { rows } = await database.query(
    "SELECT balance FROM accounts WHERE id = 3",
  );
  assert.equal(Number(rows[0].balance), 850);
});

test("a seta sai da sessão que espera e aponta para quem segura a chave", async (t) => {
  await createTestSchema(t, database);
  for (const strategy of [
    "insert_same_pk",
    "insert_different_pk",
    "update_same_row",
  ]) {
    const result = await lab.run({
      strategy,
      thinkTimeMs: 300,
      lockTimeoutMs: 1000,
    });
    const {
      pids: [first, second],
      snapshots: [sample],
    } = result.waitGraph;
    assert.deepEqual(result.waitGraph.names, ["João", "Maria"]);
    assert.equal(sample.rows, result.pgLocksSnapshot);
    assert.deepEqual(sample.cycle, []);
    assert.deepEqual(
      sample.links,
      strategy === "insert_different_pk"
        ? []
        : [{ pid: second, blocked_by: [first] }],
    );
  }
});
