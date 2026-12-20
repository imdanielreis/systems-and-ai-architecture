import { lockShiftRow } from "./lock-shift.js";
import { lockProfessionals } from "./lock-professionals.js";
import database from "../infra/database-postgres.js";
import { createSignal, sleep } from "./async-helpers.js";
import {
  countActiveProfessionalOnShift,
  resetShift,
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
  let snapshotMs;

  const log = (message) => {
    logs.push(message);
    console.log(message);
  };

  const leave = lockShift ? lockShiftRow : lockProfessionals;
  async function runWorker(client, doctorId) {
    const pid = client.processID;
    const name = `conn${doctorId}`;
    const tStart = elapsed();
    try {
      if (client === conn2) conn2AboutToLock.resolve();
      const { removed, seenActive } = await leave(client, {
        shiftId,
        doctorId,
        minOnDuty,
        lockTimeoutMs,
        async afterRead(rows) {
          log(`[${name}] lock adquirido: ${JSON.stringify(rows)}`);
          if (client === conn1) {
            conn1Locked.resolve();
            await Promise.all([snapshotTaken.promise, sleep(thinkTimeMs)]);
          }
        },
      });
      if (!removed) {
        log(`[${name}] saída recusada pela regra (mínimo: ${minOnDuty})`);
        timeline.push({
          label: `${name} (${pid})`,
          startMs: tStart,
          endMs: elapsed(),
          status: "wait",
          badge: "RECUSADO",
          detail: `Reavaliou após lock: ${seenActive} ativo(s)`,
        });
        return false;
      }

      log(`[${name}] COMMIT concluído | removido id ${doctorId}`);
      timeline.push({
        label: `${name} (${pid})`,
        startMs: tStart,
        endMs: elapsed(),
        status: "ok",
        badge: "COMMIT",
        detail: `Leu ${seenActive} ativo(s), removeu id ${doctorId}`,
      });
      return true;
    } catch (error) {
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

    const pid1 = conn1.processID;
    const pid2 = conn2.processID;
    log(`PIDs | conn1: ${pid1} | conn2: ${pid2}`);

    const conn1Task = runWorker(conn1, 1)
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

        removedByConn2 = await runWorker(conn2, 2).catch(() => false);
      } finally {
        conn2AboutToLock.resolve();
      }
    })();

    const monitorTask = (async () => {
      try {
        await conn2AboutToLock.promise;
        if (conn1Failed) return;

        await sleep(100);

        snapshotMs = elapsed();
        const result = await monitor.query(
          `SELECT
             pid,
             locktype,
             relation::regclass::text AS table_name,
             transactionid::text AS transactionid,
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
      sqlLevel: lockShift
        ? "READ COMMITTED + FOR UPDATE (shifts)"
        : "READ COMMITTED + FOR UPDATE",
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
      pids: [pid1, pid2],
      snapshotMs,
      pgLocksSnapshot: locks,
      timeline,
      logs,
    };
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}
