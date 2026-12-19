import { sleep } from "./async-helpers.js";
import database from "../infra/database-postgres.js";
import { ISOLATION_LEVELS } from "./isolation-levels.js";
import { runWithRetry } from "./retry-helper.js";
import {
  countActiveProfessionalOnShift,
  leave,
  resetShift,
  selectActiveProfessionalsOnShift,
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
  if (!sqlLevel) {
    throw new Error(`Nível de isolamento inválido: ${isolationLevel}`);
  }

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();
  const logs = [];
  const timeline = [];
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;

  let serializationError = null;
  let removedByConn1 = false;
  let removedByConn2 = false;
  let updatedConn1 = false;
  let updatedConn2 = false;
  let retries = 0;
  let retryOutcome = null;

  const log = (message) => {
    logs.push(message);
    console.log(message);
  };

  try {
    await resetShift(monitor, shiftId);

    const [{ rows: pid1Rows }, { rows: pid2Rows }] = await Promise.all([
      conn1.query("SELECT pg_backend_pid() AS pid"),
      conn2.query("SELECT pg_backend_pid() AS pid"),
    ]);
    const pid1 = pid1Rows[0].pid;
    const pid2 = pid2Rows[0].pid;

    await conn1.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);
    await conn2.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);
    await conn1.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);
    await conn2.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);

    log(
      `\n[${sqlLevel}] Cenário: Write Skew (turno ${shiftId}, mínimo exigido: ${minOnDuty})`,
    );

    const t1Start = elapsed();
    const rows1 = await selectActiveProfessionalsOnShift(conn1, shiftId);
    const t2Start = elapsed();
    const rows2 = await selectActiveProfessionalsOnShift(conn2, shiftId);

    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    const doctor1 = rows1[0] ?? null;
    const doctor2 = rows2[1] ?? rows2[0] ?? null;

    log(
      `Ativos vistos por conn1: ${rows1.length} | alvo id: ${doctor1?.id ?? null} - ${doctor1?.name ?? null}`,
    );
    log(
      `Ativos vistos por conn2: ${rows2.length} | alvo id: ${doctor2?.id ?? null} - ${doctor2?.name ?? null}`,
    );

    if (rows1.length > minOnDuty && doctor1) {
      const res1 = await leave(conn1, doctor1.id);
      updatedConn1 = res1.rowCount === 1;
      log(
        `UPDATE pendente (conn1, id ${doctor1.id} - ${doctor1.name}): rowCount=${res1.rowCount} (aguardando COMMIT)`,
      );
    }

    if (
      rows2.length > minOnDuty &&
      doctor2 &&
      (!doctor1 || doctor2.id !== doctor1.id)
    ) {
      const res2 = await leave(conn2, doctor2.id);
      updatedConn2 = res2.rowCount === 1;
      log(
        `UPDATE pendente (conn2, id ${doctor2.id} - ${doctor2.name}): rowCount=${res2.rowCount} (aguardando COMMIT)`,
      );
    }

    const { rows: locks } = await monitor.query(
      `SELECT pid, locktype, relation::regclass::text AS table_name, mode, granted, pg_blocking_pids(pid) AS blocked_by
       FROM pg_locks
       WHERE pid IN ($1, $2) AND locktype IN ('relation', 'transactionid', 'tuple', 'page')
       ORDER BY pid, locktype, mode`,
      [pid1, pid2],
    );
    const hasSIReadLock = locks.some((lock) => lock.mode === "SIReadLock");
    log(`SIReadLock detectado em pg_locks antes do COMMIT: ${hasSIReadLock}`);
    console.table(locks);

    await conn1.query("COMMIT");
    const t1End = elapsed();
    removedByConn1 = updatedConn1;
    log(
      `COMMIT conn1 | removido do plantão (id ${doctor1?.id ?? null} - ${doctor1?.name ?? null}): ${removedByConn1}`,
    );
    timeline.push({
      label: `conn1 (${pid1})`,
      startMs: t1Start,
      endMs: t1End,
      status: "ok",
      badge: removedByConn1 ? "COMMIT" : "NOOP",
      detail: `Leu ${rows1.length} ativo(s), alvo ${doctor1?.name ?? "nenhum"}`,
    });

    try {
      await conn2.query("COMMIT");
      const t2End = elapsed();
      removedByConn2 = updatedConn2;
      log(
        `COMMIT conn2 | removido do plantão (id ${doctor2?.id ?? null} - ${doctor2?.name ?? null}): ${removedByConn2}`,
      );
      timeline.push({
        label: `conn2 (${pid2})`,
        startMs: t2Start,
        endMs: t2End,
        status: rows1.length > minOnDuty && removedByConn2 ? "anomaly" : "ok",
        badge: removedByConn2 ? "COMMIT" : "NOOP",
        detail: `Leu ${rows2.length} ativo(s), alvo ${doctor2?.name ?? "nenhum"}`,
      });
    } catch (error) {
      if (error.code === "40001") {
        const t2End = elapsed();
        serializationError = error;
        removedByConn2 = false;
        await conn2.query("ROLLBACK").catch(() => {});
        log(
          `[40001] ROLLBACK conn2 | id ${doctor2?.id ?? null} - ${doctor2?.name ?? null} não foi removido (permaneceu no plantão): ${error.message}`,
        );
        timeline.push({
          label: `conn2 (${pid2})`,
          startMs: t2Start,
          endMs: t2End,
          status: "error",
          badge: "40001 ROLLBACK",
          detail: error.message,
        });

        if (isolationLevel === "serializable" && enableRetry && maxRetries > 0 && doctor2) {
          const retryStart = elapsed();
          const retryRun = await runWithRetry(
            async () => {
              try {
                await conn2.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);
                await conn2.query(
                  "SELECT set_config('lock_timeout', $1, true)",
                  [`${lockTimeoutMs}ms`],
                );
                const freshRows = await selectActiveProfessionalsOnShift(
                  conn2,
                  shiftId,
                );
                const stillActive = freshRows.some(
                  (row) => row.id === doctor2.id,
                );
                if (freshRows.length <= minOnDuty || !stillActive) {
                  await conn2.query("ROLLBACK");
                  return {
                    removed: false,
                    outcome: "refused_after_retry",
                    seenActive: freshRows.length,
                  };
                }
                await leave(conn2, doctor2.id);
                await conn2.query("COMMIT");
                return {
                  removed: true,
                  outcome: "committed_after_retry",
                  seenActive: freshRows.length,
                };
              } catch (attemptError) {
                await conn2.query("ROLLBACK");
                throw attemptError;
              }
            },
            { maxRetries, baseDelayMs, initialError: error },
          ).catch((retryError) => {
            if (retryError.code !== "40001") throw retryError;
            return { retries: retryError.retries, result: { removed: false, outcome: "exhausted" } };
          });

          retries = retryRun.retries;
          retryOutcome = retryRun.result.outcome;
          removedByConn2 = retryRun.result.removed;
          const exhausted = retryOutcome === "exhausted";
          log(`[RETRY conn2] tentativas=${retries} | desfecho=${retryOutcome}`);
          timeline.push({
            label: `conn2 retry (${pid2})`,
            startMs: retryStart,
            endMs: elapsed(),
            status: exhausted ? "error" : "wait",
            badge: `RETRY (${retries}x)`,
            detail: exhausted ? "Limite de retries atingido" : `Reavaliou com ${retryRun.result.seenActive} ativo(s): ${retryOutcome}`,
          });
        }
      } else {
        throw error;
      }
    }

    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);
    const hasAnomaly = activeCount < minOnDuty;

    log(`Quantidade de médicos de plantão ao final: ${activeCount}`);

    if (hasAnomaly) {
      log(
        `[WRITE SKEW DETECTADO · ${sqlLevel}] conn1 leu ${rows1.length} e conn2 leu ${rows2.length} ativos, mas atualizaram linhas diferentes (${doctor1?.id ?? null} - ${doctor1?.name ?? null} e ${doctor2?.id ?? null} - ${doctor2?.name ?? null}). Sem conflito na mesma linha, ambos os commits passaram e o mínimo (${minOnDuty}) foi violado.`,
      );
    } else if (serializationError) {
      log(
        `[OK · WRITE SKEW EVITADO · ${sqlLevel}] O PostgreSQL detectou a dependência cruzada (SSI) e abortou conn2 (40001), preservando ${activeCount} médico(s) ativo(s).`,
      );
    } else {
      log(
        `[OK · ${sqlLevel}] Invariante preservada (${activeCount} ativo(s), mínimo: ${minOnDuty}).`,
      );
    }

    return {
      failedCount: serializationError && (!retryOutcome || retryOutcome === "exhausted") ? 1 : 0,
      scenario: isolationLevel,
      isolationLevel,
      sqlLevel,
      activeCount,
      minOnDuty,
      hasAnomaly,
      removedByConn1,
      removedByConn2,
      hasSIReadLock,
      retries,
      retryOutcome,
      totalDurationMs: elapsed(),
      serializationError: serializationError
        ? { code: serializationError.code, message: serializationError.message }
        : null,
      locks,
      pgLocksSnapshot: locks,
      timeline,
      logs,
    };
  } catch (error) {
    await Promise.allSettled([
      conn1.query("ROLLBACK"),
      conn2.query("ROLLBACK"),
    ]);
    throw error;
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}
