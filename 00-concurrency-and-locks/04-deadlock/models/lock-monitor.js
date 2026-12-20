import { setTimeout as sleep } from "node:timers/promises";
import { findCycle } from "../../shared/wait-for-graph.js";

async function snapshot(client, pids) {
  const { rows } = await client.query(
    `WITH waiting AS MATERIALIZED (
       SELECT pid, locktype, mode, granted, transactionid::text,
              relation::regclass::text AS table_name,
              pg_blocking_pids(pid) AS blocked_by,
              extract(epoch FROM clock_timestamp() - waitstart) * 1000 AS wait_ms
       FROM pg_locks WHERE NOT granted AND pid = ANY($1::int[])
     )
     SELECT * FROM waiting WHERE cardinality(blocked_by) > 0 ORDER BY pid`,
    [pids],
  );
  return rows.map((row) => ({
    ...row,
    wait_ms: Math.round(Number(row.wait_ms)),
  }));
}

export function startMonitor(client, sessions, intervalMs, start) {
  const pids = sessions.map((session) => session.processID);
  const controller = new AbortController();
  const { signal } = controller;
  const snapshots = [];
  let failure;
  let peakWaitMs = 0;
  const task = (async () => {
    let previous = "[]";
    while (!signal.aborted) {
      const rows = await snapshot(client, pids);
      peakWaitMs = Math.max(peakWaitMs, ...rows.map((row) => row.wait_ms));
      const signature = JSON.stringify(
        rows.map(({ wait_ms, ...rest }) => rest),
      );
      if (signature !== previous) {
        previous = signature;
        snapshots.push({
          elapsedMs: Math.round(performance.now() - start),
          rows,
          cycle: findCycle(rows),
        });
      }
      await sleep(intervalMs, undefined, { signal });
    }
  })().catch((error) => {
    if (error.name !== "AbortError") failure = error;
  });

  return async () => {
    controller.abort();
    await task;
    if (failure) throw failure;
    return { snapshots, peakWaitMs };
  };
}
