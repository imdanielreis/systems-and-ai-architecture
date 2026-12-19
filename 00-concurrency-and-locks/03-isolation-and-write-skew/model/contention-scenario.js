import database from "../infra/database-postgres.js";
import { sleep } from "./async-helpers.js";
import { ISOLATION_LEVELS } from "./isolation-levels.js";
import { runWithRetry } from "./retry-helper.js";
import {
  leave,
  selectActiveProfessionalsOnShift,
} from "./shift-repository.js";

export function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.ceil((p / 100) * sortedValues.length) - 1,
  );
  return sortedValues[idx];
}

async function seedShifts(client, first, shifts, size) {
  await client.query("DELETE FROM professionals");
  await client.query(
    `INSERT INTO shifts (id, shift_name)
     SELECT id, 'Turno ' || id FROM generate_series($1::int, $2::int) id
     ON CONFLICT (id) DO NOTHING`,
    [first, first + shifts - 1],
  );
  await client.query(
    `INSERT INTO professionals (id, shift_id, name, currently_on_duty)
     SELECT id, $1::int + (id - 1) % $2::int, 'Dr-' || id, true
     FROM generate_series(1, $3::int) id`,
    [first, shifts, shifts * size],
  );
}

async function warmPool(pool, workers) {
  const connections = await Promise.allSettled(
    Array.from({ length: workers }, () => pool.connect()),
  );
  for (const connection of connections) {
    if (connection.status === "fulfilled") connection.value.release();
  }
  const failure = connections.find((c) => c.status === "rejected");
  if (failure) throw failure.reason;
}

export async function runContentionBenchmark({
  strategy = "serializable",
  workers = 10,
  shiftId = 1,
  shifts = 1,
  professionalsPerShift = Math.ceil(workers / shifts),
  warm = true,
  observe = true,
  quiet = false,
  minOnDuty = 1,
  maxRetries = 10,
  baseDelayMs = 5,
  thinkTimeMs = 0,
  lockTimeoutMs = 3000,
} = {}) {
  if (![workers, shifts, professionalsPerShift, minOnDuty].every(
    (n) => Number.isInteger(n) && n > 0,
  ) || workers > 50 || shifts > workers || minOnDuty > professionalsPerShift ||
      workers > shifts * professionalsPerShift) {
    throw new RangeError("Confira workers (1–50), turnos, médicos por turno e mínimo.");
  }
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
    if (!quiet) console.log(message);
  };

  let locks = [];
  let hasSIReadLock = false;

  try {
    await seedShifts(monitor, shiftId, shifts, professionalsPerShift);
    if (warm) await warmPool(pool, workers);
    const pids = new Set();

    const startedAt = performance.now();
    const elapsed = () => Math.round((performance.now() - startedAt) * 100) / 100;

    log(
      `\n[BENCHMARK · ${sqlLevel}] workers=${workers} | minOnDuty=${minOnDuty} | thinkTimeMs=${thinkTimeMs} | lockTimeoutMs=${lockTimeoutMs} | maxRetries=${isPessimistic ? 0 : maxRetries}`,
    );

    const workerPromises = Array.from({ length: workers }, async (_, index) => {
      const targetShift = shiftId + (index % shifts);
      const doctorId = index + 1;
      const workerName = `Dr-${String(doctorId).padStart(2, "0")}`;
      const startMs = elapsed();

      const executeAttempt = async () => {
        const client = await pool.connect();
        pids.add(client.processID);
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
            targetShift,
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
            durationMs: Number((endMs - startMs).toFixed(2)),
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
          durationMs: Number((endMs - startMs).toFixed(2)),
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
          durationMs: Number((endMs - startMs).toFixed(2)),
          removed: false,
          reason: error.message,
          retries: error.retries ?? 0,
          retryDelayMs: error.totalDelayMs ?? 0,
          exceededRetries: strategy === "serializable" && error.code === "40001",
          timeout: error.code === "55P03",
          errorCode: error.code ?? "ERROR",
        };
      }
    });

    let done = false;
    async function sampleLocks() {
      while (observe && !done) {
        await sleep(5);
        if (done || !pids.size) continue;
        const { rows } = await monitor.query(
          `SELECT pid, locktype, relation::regclass::text AS table_name,
                  mode, granted, pg_blocking_pids(pid) AS blocked_by
           FROM pg_locks
           WHERE pid = ANY($1::int[])
             AND locktype IN ('relation', 'transactionid', 'tuple', 'page')
           ORDER BY granted, pid, locktype, mode`,
          [[...pids]],
        );
        const observed = rows.some((lock) => lock.mode === "SIReadLock");
        if ((observed && !hasSIReadLock) ||
            (observed === hasSIReadLock && rows.length > locks.length)) {
          locks = rows;
        }
        hasSIReadLock ||= observed;
      }
    }

    let totalDurationMs;
    const results = Promise.all(workerPromises).finally(() => {
      totalDurationMs = elapsed();
      done = true;
    });
    const [workerResults] = await Promise.all([results, sampleLocks()]);
    const { rows: coverage } = await monitor.query(
      `SELECT shift_id, (COUNT(*) FILTER (WHERE currently_on_duty))::int AS active
       FROM professionals GROUP BY shift_id ORDER BY shift_id`,
    );
    const activeCount = coverage.reduce((sum, row) => sum + row.active, 0);
    const hasAnomaly = coverage.length !== shifts || coverage.some((row) => row.active < minOnDuty);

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
      latencyP99Ms: percentile(durations, 99),
      initialCount: shifts * professionalsPerShift,
      coverage,
      throughput: workers * 1000 / totalDurationMs,
      totalDelayMs: workerResults.reduce((sum, w) => sum + w.retryDelayMs, 0),
      serializationFailures: totalRetries + workerResults.filter((w) => w.errorCode === "40001").length,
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
