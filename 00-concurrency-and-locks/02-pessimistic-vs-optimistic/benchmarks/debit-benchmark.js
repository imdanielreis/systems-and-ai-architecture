import database from "../infra/database-postgres.js";
import postgresAccount from "../models/postgres-account.js";

const STRATEGIES = [
  { label: "Pessimista", fn: postgresAccount.runPessimisticDebit },
  { label: "Otimista", fn: postgresAccount.runOptimisticDebit },
  {
    label: "Otimista com backoff",
    fn: postgresAccount.runOptimisticDebit,
    options: { backoff: true },
  },
  { label: "Atomic Update", fn: postgresAccount.runAtomicDebit },
];

export const DEFAULT_SCENARIOS = [
  {
    name: "Cenário A - Baixa Contenção",
    accountCount: 1000,
    thinkTimeMs: 0,
    workers: 50,
    opsPerWorker: 10,
    amount: 10,
  },
  {
    name: "Cenário B - Hot Row (Alta Contenção)",
    accountCount: 1,
    thinkTimeMs: 0,
    workers: 100,
    opsPerWorker: 20,
    amount: 50,
  },
  {
    name: "Cenário C - Contenção Moderada (Think Time 25ms)",
    accountCount: 10,
    thinkTimeMs: 25,
    workers: 50,
    opsPerWorker: 10,
    amount: 10,
  },
];

function getPercentile(sortedValues, percentile) {
  if (sortedValues.length === 0) return 0;
  const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(0, Math.min(sortedValues.length - 1, index))];
}

export async function runScenario({
  pool,
  name,
  strategyFn,
  options,
  accountCount,
  thinkTimeMs,
  workers = 50,
  opsPerWorker = 10,
  amount = 10,
}) {
  const initialBalance = 1_000_000;

  await pool.query("TRUNCATE TABLE accounts");
  await pool.query(
    `INSERT INTO accounts (id, balance, version)
     SELECT g, $1, 1
       FROM generate_series(1, $2) AS g`,
    [initialBalance, accountCount],
  );

  // Cada estratégia recebe a mesma sequência de contas por worker.
  let seed = 42;
  const accounts = Array.from({ length: workers }, () =>
    Array.from({ length: opsPerWorker }, () => {
      seed = (seed * 16807) % 2147483647;
      return 1 + Math.floor((seed / 2147483647) * accountCount);
    }),
  );
  const debits = Array(accountCount + 1).fill(0);
  const latencies = [];
  let succeeded = 0;
  let failed = 0;
  let timeouts = 0;
  let conflicts = 0;
  let totalRetries = 0;

  const start = performance.now();

  await Promise.all(
    accounts.map(async (ids) => {
      for (const accountId of ids) {
        const opStart = performance.now();
        const result = await strategyFn(pool, {
          accountId,
          amount,
          thinkTimeMs,
          ...options,
        });
        latencies.push(performance.now() - opStart);

        totalRetries += result.retries;
        if (result.success) {
          succeeded++;
          debits[accountId]++;
        } else {
          failed++;
          if (result.timeout) timeouts++;
          if (result.conflict) conflicts++;
        }
      }
    }),
  );

  const durationMs = performance.now() - start;
  latencies.sort((a, b) => a - b);

  const avgLatencyMs =
    latencies.reduce((sum, val) => sum + val, 0) / latencies.length;
  const throughputOpsSec = (succeeded / durationMs) * 1000;

  const { rows } = await pool.query(
    "SELECT id, balance, version FROM accounts",
  );
  const consistent =
    rows.length === accountCount &&
    rows.every(
      ({ id, balance, version }) =>
        Number(balance) >= 0 &&
        Number(balance) === initialBalance - debits[id] * amount &&
        version === 1 + debits[id],
    );

  const metrics = {
    cenario: name,
    duracaoMs: Number(durationMs.toFixed(2)),
    opsPorSeg: Number(throughputOpsSec.toFixed(2)),
    mediaMs: Number(avgLatencyMs.toFixed(2)),
    p50Ms: Number(getPercentile(latencies, 50).toFixed(2)),
    p90Ms: Number(getPercentile(latencies, 90).toFixed(2)),
    p95Ms: Number(getPercentile(latencies, 95).toFixed(2)),
    p99Ms: Number(getPercentile(latencies, 99).toFixed(2)),
    maxMs: Number((latencies[latencies.length - 1] ?? 0).toFixed(2)),
    sucessos: succeeded,
    falhas: failed,
    retries: totalRetries,
    timeouts,
    conflitosEsgotados: conflicts,
    saldoIntegro: consistent,
  };

  console.log(`\n=== ${name} ===`);
  console.table(metrics);

  return metrics;
}

export async function runBenchmarks(scenarios = DEFAULT_SCENARIOS) {
  const pool = database.getPool(20);
  const report = [];
  const throughput = [];

  try {
    for (const scenario of scenarios) {
      const row = { cenário: scenario.name };
      for (const { label, fn, options } of STRATEGIES) {
        const metrics = await runScenario({
          ...scenario,
          pool,
          name: `${scenario.name} - ${label}`,
          strategyFn: fn,
          options,
        });
        report.push(metrics);
        row[label] = metrics.opsPorSeg;
      }
      throughput.push(row);
    }

    console.log(
      "\n================ RELATÓRIO FINAL (PERCENTIS) ================",
    );
    console.table(report);
    console.log("\nDébitos aprovados por segundo");
    console.table(throughput);
    return report;
  } finally {
    await pool.end();
  }
}
