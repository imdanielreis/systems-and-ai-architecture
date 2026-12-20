import { withLab } from "./infra/database-postgres.js";
import { runBatch } from "./models/postgres-account.js";
import { pix, stress } from "./models/scenarios.js";

const [
  rounds = 30,
  workers = 5,
  count = 3,
  thinkTimeMs = 100,
  maxRetries = 5,
  monitor = 0,
] = process.argv.slice(2).map(Number);
if (
  ![rounds, workers, count, thinkTimeMs, maxRetries, monitor].every(
    Number.isSafeInteger,
  ) ||
  workers < 1 ||
  workers > 50 ||
  rounds < 1 ||
  rounds > 1000 ||
  count < 2 ||
  count > 1000 ||
  thinkTimeMs < 0 ||
  thinkTimeMs > 5000 ||
  maxRetries < 0 ||
  maxRetries > 10 ||
  ![0, 1].includes(monitor)
)
  throw new RangeError("Parâmetros inválidos.");

const requests =
  workers === 5 && count === 3
    ? stress
    : Array.from({ length: workers }, (_, i) => {
        const left = ((2 * Math.floor(i / 2)) % count) + 1;
        const right = (left % count) + 1;
        return i % 2 ? pix(right, left, 1) : pix(left, right, 1);
      });
const variants = [
  ["conditional", false],
  ["conditional", true],
  ["separate", false],
  ["separate", true],
  ["single", true],
];
const samples = variants.map(() => []);
const environment = await withLab(workers, async (lab) => {
  const { rows } = await lab.monitor.query(
    "SELECT version(), current_setting('deadlock_timeout') AS deadlock_timeout",
  );
  for (let round = 0; round <= rounds; round++) {
    for (let j = 0; j < variants.length; j++) {
      const index = (round + j) % variants.length;
      const [strategy, ordered] = variants[index];
      const run = await runBatch(lab, {
        requests,
        count,
        strategy,
        ordered,
        thinkTimeMs,
        maxRetries,
        monitorLocks: Boolean(monitor),
      });
      if (run.outcome !== "OK") process.exitCode = 1;
      if (round) samples[index].push(run);
    }
  }
  return { ...rows[0], node: process.version };
});

const summary = samples.map((runs, index) => {
  const [strategy, ordered] = variants[index];
  const results = runs.flatMap((r) => r.results);
  const sum = (key) => runs.reduce((n, run) => n + run[key], 0);
  const times = results.map((r) => r.elapsedMs).sort((a, b) => a - b);
  const percentile = (p) => times[Math.ceil(p * times.length) - 1];
  const commits = results.filter((r) => r.status === "COMMITTED").length;
  const refused = results.filter(
    (r) => r.status === "INSUFFICIENT_FUNDS",
  ).length;
  const retries = sum("totalRetries");
  return {
    strategy,
    ordered,
    requests: times.length,
    commits,
    refused,
    failures: times.length - commits - refused,
    invalidRounds: runs.filter(
      (r) => !r.reconciled || !r.totalPreserved || r.hasNegativeBalance,
    ).length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    meanBatchMs: sum("totalTimeMs") / rounds,
    commitsPerSecond: (1000 * commits) / sum("totalTimeMs"),
    deadlocks: sum("totalDeadlocks"),
    deadlocksPerAttempt: sum("totalDeadlocks") / (times.length + retries),
    retriesPerRequest: retries / times.length,
    backoffMs: sum("backoffMs"),
    peakSampledWaitMs: monitor
      ? Math.max(...runs.map((r) => r.peakWaitMs))
      : null,
    snapshotsWithCycle: monitor ? sum("snapshotsWithCycle") : null,
  };
});
console.log(
  JSON.stringify(
    {
      environment,
      rounds,
      workers,
      count,
      thinkTimeMs,
      maxRetries,
      monitor,
      requests,
      summary,
    },
    null,
    2,
  ),
);
