import database from "../infra/database-postgres.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createInitialAccounts() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance) VALUES ($1, $2), ($3, $4)",
      [1, 1000.0, 2, 1000.0],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

async function proveLockCompatibility({
  strategy,
  scenario = strategy || "insert_same_pk",
  targetAccountId = 3,
  thinkTimeMs,
  holdTimeMs = thinkTimeMs ?? 1500,
  rollback = false,
  lockTimeoutMs = 1000,
  silent = false,
} = {}) {
  const conn2TargetId =
    scenario === "insert_different_pk" ? targetAccountId + 1 : targetAccountId;
  const safeLockTimeoutMs = Math.max(
    50,
    Math.trunc(Number(lockTimeoutMs) || 1000),
  );
  const safeHoldTimeMs = Math.max(0, Math.trunc(Number(holdTimeMs) || 0));

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  const logs = [];
  const timeline = [];
  const t0 = performance.now();
  const nowMs = () => Math.round(performance.now() - t0);

  try {
    if (scenario === "update_same_row") {
      await monitor.query(
        "INSERT INTO accounts (id, balance) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [targetAccountId, 1000.0],
      );
    } else {
      await monitor.query("DELETE FROM accounts WHERE id IN ($1, $2)", [
        targetAccountId,
        conn2TargetId,
      ]);
    }

    const conn1Pid = conn1.processID;
    const conn2Pid = conn2.processID;
    logs.push(`conn1 PID: ${conn1Pid} | conn2 PID: ${conn2Pid}`);
    logs.push(
      `Cenário: ${scenario} | holdTime=${safeHoldTimeMs}ms | lock_timeout=${safeLockTimeoutMs}ms`,
    );

    const c1Start = nowMs();
    await conn1.query("BEGIN");
    if (scenario === "update_same_row") {
      await conn1.query(
        "UPDATE accounts SET balance = balance - 100 WHERE id = $1",
        [targetAccountId],
      );
      logs.push(
        `[${nowMs()}ms] conn1 executou UPDATE na conta id=${targetAccountId} (aguardando COMMIT)`,
      );
    } else {
      await conn1.query("INSERT INTO accounts (id, balance) VALUES ($1, $2)", [
        targetAccountId,
        1000.0,
      ]);
      logs.push(
        `[${nowMs()}ms] conn1 executou INSERT na conta id=${targetAccountId} (aguardando COMMIT)`,
      );
    }

    const c2Start = nowMs();
    const conn2Task = (async () => {
      try {
        await conn2.query("BEGIN");
        await conn2.query("SELECT set_config('lock_timeout', $1, true)", [
          `${safeLockTimeoutMs}ms`,
        ]);
        if (scenario === "update_same_row") {
          await conn2.query(
            "UPDATE accounts SET balance = balance - 50 WHERE id = $1",
            [conn2TargetId],
          );
        } else {
          await conn2.query(
            "INSERT INTO accounts (id, balance) VALUES ($1, $2)",
            [conn2TargetId, 1000.0],
          );
        }
        await conn2.query("COMMIT");
        const c2End = nowMs();
        logs.push(
          `[${c2End}ms] conn2 comitada com sucesso no id=${conn2TargetId}.`,
        );
        timeline.push({
          label: `conn2 (PID ${conn2Pid})`,
          startMs: c2Start,
          endMs: c2End,
          status: "ok",
          badge: "COMMIT",
          detail: `Operação concluída em id=${conn2TargetId}`,
        });
        return { outcome: "COMMIT", reason: "COMMIT concluído" };
      } catch (error) {
        await conn2.query("ROLLBACK");
        const outcome = { "55P03": "LOCK TIMEOUT", 23505: "CHAVE DUPLICADA" }[
          error.code
        ];
        if (!outcome) return { error };
        const c2End = nowMs();
        logs.push(`[${c2End}ms] conn2 abortada: ${error.message}`);
        timeline.push({
          label: `conn2 (PID ${conn2Pid})`,
          startMs: c2Start,
          endMs: c2End,
          status: "blocked",
          badge: outcome,
          detail: error.message,
        });
        return { outcome, reason: error.message };
      }
    })();

    const snapDelay =
      safeHoldTimeMs > 0
        ? Math.min(
            220,
            Math.floor(Math.min(safeHoldTimeMs, safeLockTimeoutMs) * 0.5),
          )
        : Math.min(150, Math.floor(safeLockTimeoutMs * 0.5));
    await sleep(snapDelay);

    const snapStart = nowMs();
    const locks = await monitor.query(
      `SELECT
         pid,
         locktype,
         transactionid,
         pg_blocking_pids(pid) AS blocked_by,
         relation::regclass::text AS table_name,
         mode,
         granted
       FROM pg_locks
       WHERE pid IN ($1, $2)
         AND (relation = 'accounts'::regclass OR locktype IN ('transactionid', 'tuple'))
       ORDER BY pid, locktype, granted DESC;`,
      [conn1Pid, conn2Pid],
    );
    const pgLocksSnapshot = locks.rows;

    timeline.push({
      label: "Monitor (pg_locks)",
      startMs: snapStart,
      endMs: nowMs(),
      status: "neutral",
      badge: "SNAPSHOT",
      detail: `${pgLocksSnapshot.length} locks inspecionados`,
    });

    if (!silent) {
      console.log(`conn1 PID: ${conn1Pid} | conn2 PID: ${conn2Pid}`);
      console.table(pgLocksSnapshot);
    }

    const remaining = safeHoldTimeMs - (nowMs() - c1Start);
    if (remaining > 0) await sleep(remaining);

    const decision = rollback ? "ROLLBACK" : "COMMIT";
    await conn1.query(decision);
    const c1End = nowMs();
    logs.push(`[${c1End}ms] conn1: ${decision}`);

    const conn2Result = await conn2Task;
    if (conn2Result.error) throw conn2Result.error;
    if (!silent) {
      console.log("conn1:", decision);
      console.log("Resultado conn2:", conn2Result);
    }

    timeline.unshift({
      label: `conn1 (PID ${conn1Pid})`,
      startMs: c1Start,
      endMs: c1End,
      status: "ok",
      badge: decision,
      detail: `Segurou o recurso por ${c1End - c1Start}ms`,
    });

    return {
      scenario,
      targetAccountId,
      conn2TargetId,
      conn1Pid,
      conn2Pid,
      durationMs: nowMs(),
      conn2Result,
      pgLocksSnapshot,
      timeline,
      logs,
    };
  } catch (error) {
    try {
      await conn1.query("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    await conn1.end();
    await conn2.end();
    await monitor.end();
  }
}

async function proveConcurrentInsertLockConflict(options = {}) {
  return proveLockCompatibility({
    scenario: "insert_same_pk",
    ...options,
  });
}

const postgres_account = {
  createInitialAccounts,
  proveLockCompatibility,
  proveConcurrentInsertLockConflict,
};

export default postgres_account;
