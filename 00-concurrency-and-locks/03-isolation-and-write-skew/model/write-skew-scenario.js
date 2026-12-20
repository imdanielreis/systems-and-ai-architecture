import database from "../infra/database-postgres.js";
import { createSignal, sleep } from "./async-helpers.js";
import { ISOLATION_LEVELS } from "./isolation-levels.js";
import { leaveByIsolation } from "./leave-by-isolation.js";
import { runWithRetry } from "./retry-helper.js";
import {
  countActiveProfessionalOnShift,
  resetShift,
} from "./shift-repository.js";

export async function runWriteSkewScenario(
  isolationLevel,
  {
    shiftId = 1,
    minOnDuty = 1,
    enableRetry = true,
    maxRetries = 3,
    baseDelayMs = 10,
    lockTimeoutMs = 3000,
    thinkTimeMs = 0,
  } = {},
) {
  const sqlLevel = ISOLATION_LEVELS[isolationLevel];
  if (!sqlLevel)
    throw new Error(`Nível de isolamento inválido: ${isolationLevel}`);

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();
  const request = {
    strategy: isolationLevel,
    shiftId,
    minOnDuty,
    lockTimeoutMs,
  };
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const timeline = [];
  const logs = [];
  const log = (message) => {
    logs.push(message);
    console.log(message);
  };

  const bothRead = createSignal();
  const firstWrite = createSignal();
  const secondWrite = createSignal();
  const firstFinished = createSignal();
  let locks = [];
  let snapshotMs;
  const access = [{ read: [] }, { read: [] }];

  async function runDoctor(client, doctorId) {
    const startMs = elapsed();
    const label = `conn${doctorId} (${client.processID})`;
    try {
      const result = await leaveByIsolation(client, {
        ...request,
        doctorId,
        async afterRead(rows) {
          access[doctorId - 1].read = rows.map((row) => row.id);
          log(
            `${label} leu ${rows.length} ativo(s): ${rows.map((row) => row.name).join(", ")}`,
          );
          if (client === conn1) {
            await bothRead.promise;
            if (thinkTimeMs) await sleep(thinkTimeMs);
          } else {
            bothRead.resolve();
            await firstWrite.promise;
          }
        },
        async beforeCommit() {
          access[doctorId - 1].written = doctorId;
          if (client === conn2) {
            secondWrite.resolve();
            await firstFinished.promise;
            return;
          }
          firstWrite.resolve();
          await secondWrite.promise;
          snapshotMs = elapsed();
          const snapshot = await monitor.query(
            `SELECT pid, locktype, transactionid::text AS transactionid, relation::regclass::text AS table_name, mode, granted, pg_blocking_pids(pid) AS blocked_by
             FROM pg_locks WHERE pid IN ($1, $2)
             AND locktype IN ('relation', 'transactionid', 'tuple', 'page')
             ORDER BY pid, locktype, mode`,
            [conn1.processID, conn2.processID],
          );
          locks = snapshot.rows;
          console.table(locks);
        },
      });
      timeline.push({
        label,
        startMs,
        endMs: elapsed(),
        status: "ok",
        badge: result.removed ? "COMMIT" : "RECUSADO",
        detail: `Leu ${result.seenActive} ativo(s), alvo id ${doctorId}`,
      });
      log(`${label} | removido do plantão: ${result.removed}`);
      return result;
    } catch (error) {
      timeline.push({
        label,
        startMs,
        endMs: elapsed(),
        status: "error",
        badge: `${error.code} ROLLBACK`,
        detail: error.message,
      });
      log(`${label} ROLLBACK | ${error.code}: ${error.message}`);
      return { removed: false, error };
    } finally {
      if (client === conn1) {
        firstWrite.resolve();
        firstFinished.resolve();
      } else {
        bothRead.resolve();
        secondWrite.resolve();
      }
    }
  }

  try {
    await resetShift(monitor, shiftId);
    log(`[${sqlLevel}] Turno ${shiftId}, mínimo exigido: ${minOnDuty}`);
    const results = await Promise.all([
      runDoctor(conn1, 1),
      runDoctor(conn2, 2),
    ]);
    let retries = 0;
    let retryOutcome = null;
    let serializationError = null;
    let failedCount = 0;
    for (const [index, result] of results.entries()) {
      if (!result.error) continue;
      if (result.error.code !== "40001") throw result.error;
      serializationError = { code: "40001", message: result.error.message };
      if (
        !enableRetry ||
        maxRetries === 0 ||
        isolationLevel !== "serializable"
      ) {
        failedCount++;
        continue;
      }
      const startMs = elapsed();
      const client = index === 0 ? conn1 : conn2;
      const doctorId = index + 1;
      try {
        const retry = await runWithRetry(
          () => leaveByIsolation(client, { ...request, doctorId }),
          { maxRetries, baseDelayMs, initialError: result.error },
        );
        retries += retry.retries;
        result.removed = retry.result.removed;
        retryOutcome = result.removed
          ? "committed_after_retry"
          : "refused_after_retry";
      } catch (error) {
        if (error.code !== "40001") throw error;
        retries += error.retries;
        retryOutcome = "exhausted";
        failedCount++;
      }
      log(`[RETRY conn${doctorId}] ${retryOutcome}`);
      timeline.push({
        label: `conn${doctorId} retry (${client.processID})`,
        startMs,
        endMs: elapsed(),
        status: retryOutcome === "exhausted" ? "error" : "wait",
        badge: `RETRY (${retries}x)`,
        detail: retryOutcome,
      });
    }
    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);
    const hasAnomaly = activeCount < minOnDuty;
    const hasSIReadLock = locks.some((row) => row.mode === "SIReadLock");
    if (hasAnomaly) timeline.at(-1).status = "anomaly";
    log(`SIReadLock detectado antes do COMMIT: ${hasSIReadLock}`);
    log(
      `[${hasAnomaly ? "WRITE SKEW DETECTADO" : "OK"} · ${sqlLevel}] ${activeCount} médico(s) de plantão ao final.`,
    );
    return {
      scenario: isolationLevel,
      isolationLevel,
      sqlLevel,
      activeCount,
      minOnDuty,
      hasAnomaly,
      removedByConn1: results[0].removed,
      removedByConn2: results[1].removed,
      hasSIReadLock,
      retries,
      retryOutcome,
      failedCount,
      serializationError,
      totalDurationMs: elapsed(),
      locks,
      pids: [conn1.processID, conn2.processID],
      access,
      snapshotMs,
      pgLocksSnapshot: locks,
      timeline,
      logs,
    };
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}
