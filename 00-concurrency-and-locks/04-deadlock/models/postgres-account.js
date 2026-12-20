import { setTimeout as sleep } from "node:timers/promises";
import { withLab } from "../infra/database-postgres.js";
import { balances, reconcile, seedAccounts } from "./account-repository.js";
import { startMonitor } from "./lock-monitor.js";
import { runWithRetry } from "./retry-helper.js";
import { transfer } from "./transfer-strategies.js";
import { scenarios } from "./scenarios.js";

function rendezvous(size) {
  let arrive;
  let timer;
  const ready = new Promise((resolve, reject) => {
    arrive = () => {
      if (--size === 0) resolve();
    };
    timer = setTimeout(() => reject(new Error("Barreira incompleta.")), 5000);
  }).finally(() => clearTimeout(timer));
  return {
    ready,
    wait: () => {
      arrive();
      return ready;
    },
  };
}

async function waitOutsideCycle(client, ready, options, [left, right]) {
  await ready;
  const until = performance.now() + 6000;
  while (true) {
    const { rows } = await client.query(
      `SELECT $1::int = ANY(pg_blocking_pids($2::int))
          AND $2::int = ANY(pg_blocking_pids($1::int)) AS cycle`,
      [left, right],
    );
    if (rows[0].cycle) break;
    if (performance.now() > until)
      throw new Error("Ciclo inicial não observado.");
    await sleep(10);
  }
  const start = performance.now();
  const result = await runWithRetry(
    client,
    async () => {
      await client.query("SELECT id FROM accounts WHERE id = 1 FOR UPDATE");
    },
    options,
  );
  if (result.status !== "COMMITTED") throw new Error(result.error);
  return {
    pid: client.processID,
    elapsedMs: Math.round(performance.now() - start),
  };
}

export async function runBatch({ monitor, sessions }, options) {
  const {
    requests,
    count = 3,
    sync,
    observer,
    monitorIntervalMs = 100,
  } = options;
  await seedAccounts(monitor, count);
  const before = await balances(monitor);
  const workers = sessions.slice(
    0,
    requests.length + Number(Boolean(observer)),
  );
  const pids = workers.map((client) => client.processID);
  const barrier = sync ? rendezvous(requests.length) : null;
  const start = performance.now();
  const stop =
    options.monitorLocks === false
      ? null
      : startMonitor(monitor, workers, monitorIntervalMs, start);
  const jobs = requests.map((request, i) =>
    transfer(workers[i], request, {
      ...options,
      afterFirstLock: barrier?.wait,
    }),
  );
  if (observer)
    jobs.push(waitOutsideCycle(workers.at(-1), barrier.ready, options, pids));

  const settled = await Promise.allSettled(jobs);
  const totalTimeMs = Math.round(performance.now() - start);
  const { snapshots, peakWaitMs } = stop
    ? await stop()
    : { snapshots: [], peakWaitMs: null };
  const failure = settled.find((job) => job.status === "rejected");
  if (failure) throw failure.reason;
  const results = settled.map((job, i) => ({ ...job.value, pid: pids[i] }));
  const outsider = observer ? results.pop() : null;
  const after = await balances(monitor);
  const integrity = reconcile(before, after, results);
  const sum = (key) =>
    results.reduce((total, result) => total + result[key], 0);
  const statuses = {};
  for (const { status } of results)
    statuses[status] = (statuses[status] ?? 0) + 1;
  const allowed = new Set(["COMMITTED"]);
  if (options.expected) allowed.add(options.expected);
  if (options.strategy !== "basic" && !sync && !options.expected) {
    allowed.add(
      options.skipAppBalanceCheck ? "CHECK_VIOLATION" : "INSUFFICIENT_FUNDS",
    );
  }
  if (options.requests.length > 1 && options.strategy === "conditional") {
    allowed.add("INSUFFICIENT_FUNDS");
  }
  const failed =
    !integrity.reconciled ||
    !integrity.totalPreserved ||
    integrity.hasNegativeBalance ||
    results.some((r) => !allowed.has(r.status)) ||
    (options.ordered !== false && sum("deadlocks") > 0);
  const missing =
    (options.expected && !statuses[options.expected]) ||
    (options.expectCycleError && !sum("deadlocks")) ||
    (observer &&
      !snapshots.some(
        ({ rows, cycle }) =>
          cycle.length &&
          !cycle.includes(outsider.pid) &&
          rows.some((row) => row.pid === outsider.pid),
      ));
  return {
    outcome: failed ? "FAILED" : missing ? "INCONCLUSIVE" : "OK",
    totalTimeMs,
    statuses,
    pids,
    outsider,
    results,
    after,
    ...integrity,
    totalDeadlocks: sum("deadlocks"),
    totalRetries: sum("retries"),
    backoffMs: sum("backoffMs"),
    snapshots,
    peakWaitMs,
    snapshotsWithCycle: snapshots.filter((s) => s.cycle.length).length,
  };
}

export function runScenario(id, overrides = {}) {
  const scenario = scenarios[id];
  if (!Object.hasOwn(scenarios, id)) throw new Error("Cenário inválido.");
  const size = scenario.requests.length + Number(Boolean(scenario.observer));
  return withLab(size, (lab) => runBatch(lab, { ...scenario, ...overrides }));
}
