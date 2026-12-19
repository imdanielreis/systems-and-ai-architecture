import database from "../infra/database-postgres.js";
import { sleep } from "./async-helpers.js";
import { ISOLATION_LEVELS } from "./isolation-levels.js";
import { runWithRetry } from "./retry-helper.js";
import {
  countActiveProfessionalOnShift,
  leave,
  selectActiveProfessionalsOnShift,
} from "./shift-repository.js";

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.ceil((p / 100) * sortedValues.length) - 1,
  );
  return sortedValues[idx];
}

async function seedShiftForWorkers(client, shiftId, workers) {
  await client.query("BEGIN");
  try {
    await client.query("DELETE FROM professionals WHERE shift_id = $1", [
      shiftId,
    ]);
    const values = [];
    const params = [];
    for (let i = 1; i <= workers; i += 1) {
      const base = (i - 1) * 5;
      values.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`,
      );
      params.push(i, shiftId, `Dr-${String(i).padStart(2, "0")}`, true, 1);
    }
    await client.query(
      `INSERT INTO professionals (id, shift_id, name, currently_on_duty, version) VALUES ${values.join(", ")}`,
      params,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runContentionBenchmark({
  strategy = "serializable",
  workers = 10,
  shiftId = 1,
  minOnDuty = 1,
  maxRetries = 10,
  baseDelayMs = 5,
  thinkTimeMs = 0,
  lockTimeoutMs = 3000,
} = {}) {
  const lockShift = strategy === "lock_shift";
  const isPessimistic = lockShift || strategy === "pessimistic_for_update";
  const sqlLevel = isPessimistic
    ? `READ COMMITTED + FOR UPDATE (${lockShift ? "shifts" : "professionals"})`
    : ISOLATION_LEVELS[strategy];

  if (!sqlLevel) {
    throw new Error(`Estratégia inválida: ${strategy}`);
  }

  const pool = database.getPool(Math.min(workers + 5, 50));
  const monitor = await database.getNewClient();
  const logs = [];
  const log = (message) => {
    logs.push(message);
    console.log(message);
  };

  let locks = [];
  let hasSIReadLock = false;

  try {
    await seedShiftForWorkers(monitor, shiftId, workers);

    const startedAt = Date.now();
    const elapsed = () => Date.now() - startedAt;

    log(
      `\n[BENCHMARK · ${sqlLevel}] workers=${workers} | minOnDuty=${minOnDuty} | thinkTimeMs=${thinkTimeMs} | lockTimeoutMs=${lockTimeoutMs} | maxRetries=${isPessimistic ? 0 : maxRetries}`,
    );

    const workerPromises = Array.from({ length: workers }, async (_, index) => {
      const doctorId = index + 1;
      const workerName = `Dr-${String(doctorId).padStart(2, "0")}`;
      const startMs = elapsed();

      const executeAttempt = async () => {
        const client = await pool.connect();
        try {
          const beginSql = isPessimistic
            ? "BEGIN ISOLATION LEVEL READ COMMITTED"
            : `BEGIN ISOLATION LEVEL ${sqlLevel}`;

          await client.query(beginSql);
          await client.query("SELECT set_config('lock_timeout', $1, true)", [
            `${lockTimeoutMs}ms`,
          ]);

          const activeRows = await selectActiveProfessionalsOnShift(
            client,
            shiftId,
            { forUpdate: isPessimistic && !lockShift, lockShift },
          );

          if (thinkTimeMs > 0) {
            await sleep(thinkTimeMs);
          }

          const stillActive = activeRows.some((row) => row.id === doctorId);
          if (activeRows.length <= minOnDuty || !stillActive) {
            await client.query("ROLLBACK");
            return { removed: false, reason: "rule_refused" };
          }

          await leave(client, doctorId);
          await client.query("COMMIT");
          return { removed: true, reason: "committed" };
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      };

      try {
        if (strategy === "serializable") {
          const { result, retries, totalDelayMs } = await runWithRetry(
            executeAttempt,
            { maxRetries, baseDelayMs },
          );
          const endMs = elapsed();
          return {
            workerNum: doctorId,
            workerName,
            startMs,
            endMs,
            durationMs: endMs - startMs,
            removed: result.removed,
            reason: result.reason,
            retries,
            retryDelayMs: totalDelayMs,
            exceededRetries: false,
            timeout: false,
            errorCode: null,
          };
        }

        const result = await executeAttempt();
        const endMs = elapsed();
        return {
          workerNum: doctorId,
          workerName,
          startMs,
          endMs,
          durationMs: endMs - startMs,
          removed: result.removed,
          reason: result.reason,
          retries: 0,
          retryDelayMs: 0,
          exceededRetries: false,
          timeout: false,
          errorCode: null,
        };
      } catch (error) {
        const endMs = elapsed();
        return {
          workerNum: doctorId,
          workerName,
          startMs,
          endMs,
          durationMs: endMs - startMs,
          removed: false,
          reason: error.message,
          retries: error.retries ?? 0,
          retryDelayMs: error.totalDelayMs ?? 0,
          exceededRetries: error.code === "40001",
          timeout: error.code === "55P03",
          errorCode: error.code ?? "ERROR",
        };
      }
    });

    const monitorPromise = (async () => {
      await sleep(Math.min(50, Math.max(10, thinkTimeMs || 20)));
      const result = await monitor.query(
        `SELECT pid, locktype, relation::regclass::text AS table_name, mode, granted, pg_blocking_pids(pid) AS blocked_by
         FROM pg_locks
         WHERE relation::regclass::text IN ('professionals', 'shifts')
           AND locktype IN ('relation', 'transactionid', 'tuple', 'page')
         ORDER BY granted, pid, locktype, mode
         LIMIT 50`,
      );
      locks = result.rows;
      hasSIReadLock = locks.some((lock) => lock.mode === "SIReadLock");
    })();

    const workerResults = await Promise.all(workerPromises);
    await monitorPromise;
    const totalDurationMs = elapsed();

    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);
    const hasAnomaly = activeCount < minOnDuty;

    const durations = workerResults.map((w) => w.durationMs).sort((a, b) => a - b);
    const latencyP50Ms = percentile(durations, 50);
    const latencyP95Ms = percentile(durations, 95);
    const totalRetries = workerResults.reduce((sum, w) => sum + w.retries, 0);
    const removedCount = workerResults.filter((w) => w.removed).length;
    const refusedCount = workerResults.filter(
      (w) => !w.removed && w.reason === "rule_refused",
    ).length;
    const exceededRetriesCount = workerResults.filter(
      (w) => w.exceededRetries,
    ).length;
    const timeoutCount = workerResults.filter((w) => w.timeout).length;

    const timeline = workerResults.map((w) => {
      let status = "wait";
      let badge = "RECUSADO";
      let detail = "Regra de mínimo atingida";

      if (w.removed) {
        status = hasAnomaly ? "anomaly" : "ok";
        badge = w.retries > 0 ? `COMMIT (${w.retries}x)` : "COMMIT";
        detail = `Saiu do plantão em ${w.durationMs}ms`;
      } else if (w.timeout) {
        status = "error";
        badge = "TIMEOUT 55P03";
        detail = w.reason;
      } else if (w.exceededRetries) {
        status = "error";
        badge = "MAX RETRIES";
        detail = `40001 após ${w.retries} retry(s)`;
      } else if (w.errorCode) {
        status = "error";
        badge = w.errorCode;
        detail = w.reason;
      } else if (w.retries > 0) {
        detail = `Reavaliou após ${w.retries} retry(s) (${w.durationMs}ms)`;
      }

      const line = `${w.workerName} | ${badge.padEnd(14)} | ${w.durationMs}ms | retries=${w.retries} | ${detail}`;
      log(line);

      return {
        label: w.workerName,
        startMs: w.startMs,
        endMs: w.endMs,
        status,
        badge,
        detail,
      };
    });

    log(
      `Resumo [${sqlLevel}] total=${totalDurationMs}ms | p50=${latencyP50Ms}ms | p95=${latencyP95Ms}ms | retries=${totalRetries} | ativos=${activeCount} | anomalia=${hasAnomaly}`,
    );

    return {
      scenario: strategy,
      isolationLevel: strategy,
      sqlLevel,
      workers,
      activeCount,
      minOnDuty,
      hasAnomaly,
      failedCount: workerResults.filter((w) => w.errorCode).length,
      removedCount,
      refusedCount,
      exceededRetriesCount,
      timeoutCount,
      totalRetries,
      totalDurationMs,
      latencyP50Ms,
      latencyP95Ms,
      hasSIReadLock,
      serializationError:
        totalRetries > 0 || exceededRetriesCount > 0
          ? { code: "40001", message: `${totalRetries} retry(s) por SSI` }
          : null,
      locks,
      pgLocksSnapshot: locks,
      timeline,
      logs,
      workerResults,
    };
  } finally {
    await Promise.allSettled([pool.end(), monitor.end()]);
  }
}
