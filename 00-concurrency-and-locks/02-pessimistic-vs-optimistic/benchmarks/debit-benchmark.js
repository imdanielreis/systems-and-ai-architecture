import database from "../infra/database-postgres.js";
import postgresAccount from "../models/postgres-account.js";

const STRATEGIES = [
  { label: "Pessimista", fn: postgresAccount.runPessimisticDebit },
  { label: "Otimista", fn: postgresAccount.runOptimisticDebit },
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

  const latencies = [];
  let succeeded = 0;
  let failed = 0;
  let totalRetries = 0;

  const start = performance.now();

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let i = 0; i < opsPerWorker; i++) {
        const accountId = Math.floor(Math.random() * accountCount) + 1;
        const opStart = performance.now();
        const result = await strategyFn(accountId, amount, thinkTimeMs);
        latencies.push(performance.now() - opStart);

        totalRetries += result.retries;
        if (result.success) {
          succeeded++;
        } else {
          failed++;
        }
      }
    }),
  );

  const durationMs = performance.now() - start;
  latencies.sort((a, b) => a - b);

  const avgLatencyMs =
    latencies.reduce((sum, val) => sum + val, 0) / latencies.length;
  const throughputOpsSec = (succeeded / durationMs) * 1000;

  const { rows: sumRows } = await pool.query(
    "SELECT SUM(balance) AS total_balance FROM accounts",
  );
  const actualTotal = Number(sumRows[0].total_balance);
  const expectedTotal = accountCount * initialBalance - succeeded * amount;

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
    saldoIntegro: actualTotal === expectedTotal,
  };

  console.log(`\n=== ${name} ===`);
  console.table(metrics);

  return metrics;
}

export async function runBenchmarks(scenarios = DEFAULT_SCENARIOS) {
  const pool = database.getPool(20);
  const report = [];
  const sideBySideReport = [];

  try {
    for (const scenario of scenarios) {
      const byStrategy = {};

      for (const { label, fn } of STRATEGIES) {
        const metrics = await runScenario({
          ...scenario,
          pool,
          name: `${scenario.name} - ${label}`,
          strategyFn: (id, amt, think) => fn(pool, id, amt, think),
        });
        report.push(metrics);
        byStrategy[label] = metrics;
      }

      const p = byStrategy["Pessimista"];
      const o = byStrategy["Otimista"];
      const a = byStrategy["Atomic Update"];

      sideBySideReport.push({
        cenario: scenario.name,
        "pess_ops/s": p?.opsPorSeg,
        "otim_ops/s": o?.opsPorSeg,
        "atom_ops/s": a?.opsPorSeg,
        pess_p50Ms: p?.p50Ms,
        otim_p50Ms: o?.p50Ms,
        atom_p50Ms: a?.p50Ms,
        pess_p95Ms: p?.p95Ms,
        otim_p95Ms: o?.p95Ms,
        atom_p95Ms: a?.p95Ms,
        pess_p99Ms: p?.p99Ms,
        otim_p99Ms: o?.p99Ms,
        atom_p99Ms: a?.p99Ms,
        otim_retries: o?.retries,
        otim_falhas: o?.falhas,
      });
    }

    console.log("\n================ RELATÓRIO FINAL (PERCENTIS) ================");
    console.table(report);

    console.log("\n============= COMPARATIVO LADO A LADO (POR CENÁRIO) =============");
    console.table(sideBySideReport);
  } finally {
    await pool.end();
  }
}
