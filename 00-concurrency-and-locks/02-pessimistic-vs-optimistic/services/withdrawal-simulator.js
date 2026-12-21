import database from "../infra/database-postgres.js";
import postgresAccount from "../models/postgres-account.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createGate(parties, timeoutMs) {
  let remaining = parties;
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  const timer = setTimeout(() => {
    open(new Error("Tempo esgotado esperando as leituras do --sync"));
  }, timeoutMs);
  return {
    cancel(error) {
      clearTimeout(timer);
      open(error);
    },
    async arrive() {
      remaining -= 1;
      if (remaining === 0) {
        clearTimeout(timer);
        open();
      }
      const failure = await opened;
      if (failure) throw failure;
    },
  };
}

export async function simulateConcurrentWithdrawals({
  pool: externalPool,
  strategy = "pessimistic",
  initialBalance = 1000,
  withdrawAmount = 100,
  workers = 15,
  thinkTimeMs = 50,
  maxRetries = 100,
  lockTimeoutMs = 3000,
  backoff = false,
  accountId = 1,
  sync = false,
  syncTimeoutMs = 10000,
} = {}) {
  const strategyFn = postgresAccount.DEBIT_STRATEGIES[strategy];
  if (!strategyFn) {
    throw new Error(`Estratégia inválida: '${strategy}'`);
  }

  const ownsPool = !externalPool;
  const activePool =
    externalPool || database.getPool(Math.max(20, workers + 2));

  try {
    await activePool.query(
      `INSERT INTO accounts (id, balance, version)
       VALUES ($1, $2, 1)
       ON CONFLICT (id) DO UPDATE SET balance = EXCLUDED.balance, version = 1;`,
      [accountId, initialBalance],
    );

    const gate =
      sync && strategy === "none" ? createGate(workers, syncTimeoutMs) : undefined;
    const sessions = new Set();
    const workerPool = {
      async connect() {
        const client = await activePool.connect();
        sessions.add(client.processID);
        return client;
      },
      async query(sql, values) {
        const client = await this.connect();
        try {
          return await client.query(sql, values);
        } finally {
          client.release();
        }
      },
    };

    const t0 = performance.now();
    const nowMs = () => Math.round(performance.now() - t0);

    const workerPromises = Array.from({ length: workers }, (_, idx) => {
      const workerNum = idx + 1;
      return (async () => {
        const startMs = nowMs();
        const opResult = await strategyFn(workerPool, {
          accountId,
          amount: withdrawAmount,
          thinkTimeMs,
          maxRetries,
          lockTimeoutMs,
          backoff,
          gate,
        });
        const endMs = nowMs();

        return {
          workerNum,
          startMs,
          endMs,
          ...opResult,
        };
      })().catch((error) => {
        gate?.cancel(error);
        throw error;
      });
    });

    const monitorPromise = (async () => {
      const monitor = await activePool.connect();
      try {
        await sleep(Math.max(25, Math.min(thinkTimeMs + 20, 180)));
        const pids = [...sessions].filter((pid) => pid !== monitor.processID);
        const snapshotMs = nowMs();
        const { rows } = await monitor.query(
          `SELECT pid, locktype, transactionid, pg_blocking_pids(pid) AS blocked_by, relation::regclass::text AS table_name, mode, granted
           FROM pg_locks
           WHERE pid = ANY($1::int[])
             AND (relation = 'accounts'::regclass OR locktype IN ('transactionid', 'tuple'))
           ORDER BY granted ASC, pid ASC, locktype ASC`,
          [pids],
        );
        return { pgLocksSnapshot: rows, pids, snapshotMs };
      } finally {
        monitor.release();
      }
    })();

    const [workerResults, snapshot] = await Promise.all([
      Promise.all(workerPromises),
      monitorPromise,
    ]).catch(async (error) => {
      if (gate) {
        gate.cancel(error);
        await Promise.allSettled([...workerPromises, monitorPromise]);
      }
      throw error;
    });

    const totalDurationMs = Math.max(
      ...workerResults.map((worker) => worker.endMs),
    );

    const { rows: finalRows } = await activePool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );
    const actualBalance = Number(finalRows[0]?.balance ?? 0);
    const finalVersion = Number(finalRows[0]?.version ?? 1);

    const approvedCount = workerResults.filter((w) => w.success).length;
    const conflictCount = workerResults.filter((w) => w.conflict).length;
    const timeoutCount = workerResults.filter((w) => w.timeout).length;

    const rejectedCount =
      workers - approvedCount - conflictCount - timeoutCount;

    const totalRetries = workerResults.reduce(
      (acc, w) => acc + (w.retries ?? 0),
      0,
    );

    const maxPossibleWithdrawals = Math.floor(initialBalance / withdrawAmount);

    const expectedApproved = Math.min(
      workers - timeoutCount - conflictCount,
      maxPossibleWithdrawals,
    );

    const expectedBalance = Number(
      (initialBalance - expectedApproved * withdrawAmount).toFixed(2),
    );

    const expectedIfAllApprovedApplied = Number(
      (initialBalance - approvedCount * withdrawAmount).toFixed(2),
    );

    const hasAnomaly =
      (strategy !== "none" && finalVersion !== 1 + approvedCount) ||
      Math.abs(actualBalance - expectedBalance) > 0.001 ||
      actualBalance < 0 ||
      approvedCount !== expectedApproved;

    return {
      strategy,
      initialBalance,
      withdrawAmount,
      workers,
      thinkTimeMs,
      totalDurationMs,
      actualBalance,
      finalVersion,
      expectedBalance,
      expectedApproved,
      expectedIfAllApprovedApplied,
      approvedCount,
      rejectedCount,
      conflictCount,
      timeoutCount,
      totalRetries,
      hasAnomaly,
      workerResults,
      ...snapshot,
    };
  } finally {
    if (ownsPool) {
      await activePool.end();
    }
  }
}
