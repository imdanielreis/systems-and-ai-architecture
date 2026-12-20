import { withEnvironment } from "./index.js";
import {
  percentile,
  runContentionBenchmark,
} from "./model/contention-scenario.js";

const strategies = ["serializable", "pessimistic_for_update", "lock_shift"];
const args = process.argv.slice(2).map(Number);
const [
  rounds = 30,
  workers = 30,
  professionalsPerShift = workers,
  thinkTimeMs = 0,
  shifts = 1,
  warm = 1,
] = args;
if (
  !args.every(Number.isInteger) ||
  rounds < 1 ||
  thinkTimeMs < 0 ||
  ![0, 1].includes(warm) ||
  professionalsPerShift > 500
) {
  throw new RangeError(
    "Use rodadas, workers, médicos por turno, espera em ms, turnos e aquecimento (0 ou 1).",
  );
}

const samples = new Map(strategies.map((strategy) => [strategy, []]));
await withEnvironment(async () => {
  for (let round = 0; round <= rounds; round++) {
    for (let i = 0; i < strategies.length; i++) {
      const strategy = strategies[(round + i) % strategies.length];
      const result = await runContentionBenchmark({
        strategy,
        workers,
        professionalsPerShift,
        thinkTimeMs,
        shifts,
        warm: Boolean(warm),
        observe: false,
        quiet: true,
      });
      if (round > 0) samples.get(strategy).push(result);
    }
  }
});

const summary = strategies.map((strategy) => {
  const runs = samples.get(strategy);
  const sum = (key) => runs.reduce((total, run) => total + run[key], 0);
  const durations = runs
    .flatMap((run) => run.workerResults.map((w) => w.durationMs))
    .sort((a, b) => a - b);
  const requests = durations.length;
  const retries = sum("totalRetries");
  return {
    strategy,
    requests,
    p50: percentile(durations, 50),
    p95: percentile(durations, 95),
    p99: percentile(durations, 99),
    opsPerSecond: Math.round((1000 * requests) / sum("totalDurationMs")),
    commits: sum("removedCount"),
    refused: sum("refusedCount"),
    failed: sum("failedCount"),
    timeouts: sum("timeoutCount"),
    exhausted: sum("exceededRetriesCount"),
    successPct: (100 * (requests - sum("failedCount"))) / requests,
    abortPct: (100 * sum("serializationFailures")) / (requests + retries),
    retriesPerRequest: retries / requests,
    backoffMsPerRequest: sum("totalDelayMs") / requests,
    anomalies: runs.filter((r) => r.hasAnomaly).length,
  };
});

console.log(
  JSON.stringify(
    {
      rounds,
      workers,
      professionalsPerShift,
      thinkTimeMs,
      shifts,
      warm,
      summary,
    },
    null,
    2,
  ),
);
const max = Math.max(...summary.map((row) => row.p95));
for (const { strategy, p95 } of summary) {
  console.error(
    strategy.padEnd(24),
    "█".repeat(Math.ceil((40 * p95) / max)),
    p95,
    "ms (p95)",
  );
}
if (summary.some((row) => row.failed || row.anomalies)) process.exitCode = 1;
