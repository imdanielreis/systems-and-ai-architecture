import database from "../infra/database-postgres.js";
import { createSignal, sleep } from "./async-helpers.js";
import {
  countActiveProfessionalOnShift,
  leave,
  resetShift,
  selectActiveProfessionalsOnShift,
} from "./shift-repository.js";

export async function pessimisticProfessional({
  shiftId = 1,
  lockShift = false,
  minOnDuty = 1,
  thinkTimeMs = 300,
  lockTimeoutMs = 3000,
} = {}) {
  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();
  const logs = [];
  const timeline = [];
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;

  const conn1Locked = createSignal();
  const conn2AboutToLock = createSignal();
  const snapshotTaken = createSignal();
  const failures = [];
  let conn1Failed = false;
  let removedByConn1 = false;
  let removedByConn2 = false;
  let locks = [];

  const log = (message) => {
    logs.push(message);
    console.log(message);
  };

  async function runWorker(
    client,
    name,
    pid,
    doctorId,
    { beforeLockAttempt, onLockAcquired, waitBeforeCommit } = {},
  ) {
    const tStart = elapsed();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        `${lockTimeoutMs}ms`,
      ]);

      beforeLockAttempt?.();

      const activeRows = await selectActiveProfessionalsOnShift(
        client,
        shiftId,
        { forUpdate: !lockShift, lockShift },
      );

      log(`[${name}] lock adquirido: ${JSON.stringify(activeRows)}`);
      onLockAcquired?.();

      if (waitBeforeCommit) {
        await waitBeforeCommit();
      }

      const stillActive = activeRows.some((row) => row.id === doctorId);
      if (activeRows.length <= minOnDuty || !stillActive) {
        await client.query("ROLLBACK");
        log(`[${name}] saída recusada pela regra (mínimo: ${minOnDuty})`);
        timeline.push({
          label: `${name} (${pid})`,
          startMs: tStart,
          endMs: elapsed(),
          status: "wait",
          badge: "RECUSADO",
          detail: `Reavaliou após lock: ${activeRows.length} ativo(s)`,
        });
        return false;
      }

      await leave(client, doctorId);

      await client.query("COMMIT");
      log(`[${name}] COMMIT concluído | removido id ${doctorId}`);
      timeline.push({
        label: `${name} (${pid})`,
        startMs: tStart,
        endMs: elapsed(),
        status: "ok",
        badge: "COMMIT",
        detail: `Leu ${activeRows.length} ativo(s), removeu id ${doctorId}`,
      });
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      failures.push(error.code ?? "ERROR");
      log(`[${name}] Erro: ${error.code} ${error.message}`);
      timeline.push({
        label: `${name} (${pid})`,
        startMs: tStart,
        endMs: elapsed(),
        status: "error",
        badge: error.code || "ERRO",
        detail: error.message,
      });
      throw error;
    }
  }

  try {
    await resetShift(monitor, shiftId);

    const [{ rows: pid1Rows }, { rows: pid2Rows }] = await Promise.all([
      conn1.query("SELECT pg_backend_pid() AS pid"),
      conn2.query("SELECT pg_backend_pid() AS pid"),
    ]);
    const pid1 = pid1Rows[0].pid;
    const pid2 = pid2Rows[0].pid;

    log(`PIDs | conn1: ${pid1} | conn2: ${pid2}`);

    const conn1Task = runWorker(conn1, "conn1", pid1, 1, {
      onLockAcquired: () => conn1Locked.resolve(),
      waitBeforeCommit: () =>
        Promise.all([snapshotTaken.promise, sleep(thinkTimeMs)]),
    })
      .then((removed) => {
        removedByConn1 = removed;
      })
      .catch(() => {
        conn1Failed = true;
      })
      .finally(() => {
        conn1Locked.resolve();
      });

    const conn2Task = (async () => {
      try {
        await conn1Locked.promise;
        if (conn1Failed) return;

        removedByConn2 = await runWorker(conn2, "conn2", pid2, 2, {
          beforeLockAttempt: () => conn2AboutToLock.resolve(),
        }).catch(() => false);
      } finally {
        conn2AboutToLock.resolve();
      }
    })();

    const monitorTask = (async () => {
      try {
        await conn2AboutToLock.promise;
        if (conn1Failed) return;

        await sleep(100);

        const result = await monitor.query(
          `SELECT
             pid,
             locktype,
             relation::regclass::text AS table_name,
             transactionid::text AS xid,
             mode,
             granted,
             pg_blocking_pids(pid) AS blocked_by
           FROM pg_locks
           WHERE pid = ANY($1::int[])
             AND locktype IN ('relation', 'transactionid', 'tuple')
           ORDER BY granted, pid, locktype, mode`,
          [[pid1, pid2]],
        );
        locks = result.rows;

        log("\nSnapshot pg_locks durante a espera:");
        console.table(locks);
      } finally {
        snapshotTaken.resolve();
      }
    })();

    await Promise.all([conn1Task, conn2Task, monitorTask]);

    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);
    const hasAnomaly = activeCount < minOnDuty;

    log(`Quantidade de médicos de plantão ao final: ${activeCount}`);

    return {
      scenario: lockShift ? "lock_shift" : "pessimistic_for_update",
      isolationLevel: "read_committed",
      sqlLevel: lockShift ? "READ COMMITTED + FOR UPDATE (shifts)" : "READ COMMITTED + FOR UPDATE",
      activeCount,
      minOnDuty,
      hasAnomaly,
      failedCount: failures.length,
      timeoutCount: failures.filter((code) => code === "55P03").length,
      removedByConn1,
      removedByConn2,
      hasSIReadLock: false,
      serializationError: null,
      locks,
      pgLocksSnapshot: locks,
      timeline,
      logs,
    };
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}
