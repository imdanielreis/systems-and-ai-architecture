import assert from "node:assert/strict";
import test from "node:test";
import { createTestSchema } from "../test-schema.js";
import database from "./infra/database-postgres.js";
import account from "./models/postgres-account.js";

test("dois INSERTs para a mesma chave", async (t) => {
  await createTestSchema(t, database);
  const run = (options) => account.proveLockCompatibility({
    holdTimeMs: 300,
    lockTimeoutMs: 2000,
    silent: true,
    ...options,
  });

  const { conn1Pid, conn2Pid, pgLocksSnapshot, conn2Result } = await run();
  assert.equal(conn2Result.outcome, "CHAVE DUPLICADA");
  const waiting = pgLocksSnapshot.find((row) => row.pid === conn2Pid && !row.granted);
  assert.equal(waiting.mode, "ShareLock");
  assert.ok(waiting.blocked_by.includes(conn1Pid));
  assert.ok(pgLocksSnapshot.some((row) =>
    row.pid === conn1Pid && row.mode === "ExclusiveLock" &&
    row.transactionid === waiting.transactionid && row.granted
  ));

  const released = await run({ rollback: true });
  assert.equal(released.conn2Result.outcome, "COMMIT");

  const timeout = await run({ lockTimeoutMs: 100, holdTimeMs: 500 });
  assert.equal(timeout.conn2Result.outcome, "LOCK TIMEOUT");
});
