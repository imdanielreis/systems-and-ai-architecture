import path from "node:path";
import { fileURLToPath } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";
import { simulateConcurrentWithdrawals } from "./services/withdrawal-simulator.js";
import { runBenchmarks } from "./benchmarks/debit-benchmark.js";

export async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.sendInitialAccount();
}

function getStrategyFromArgs() {
  const arg = process.argv.find((item) => item.startsWith("--strategy="));
  return arg ? arg.split("=")[1] : null;
}

async function runCliSimulation(strategy) {
  await resetEnvironment();

  const sim = await simulateConcurrentWithdrawals({
    strategy,
    initialBalance: 1000,
    withdrawAmount: 100,
    workers: 15,
    thinkTimeMs: 50,
  });

  console.log(`\n=== Simulação CLI (${sim.strategy}) ===`);
  console.table({
    estrategia: sim.strategy,
    saldoInicial: sim.initialBalance,
    saldoFinal: sim.actualBalance,
    saldoEsperado: sim.expectedBalance,
    aprovados: `${sim.approvedCount}/${sim.workers}`,
    recusados: sim.rejectedCount,
    retries: sim.totalRetries,
    versaoFinal: sim.finalVersion,
    anomalia: sim.hasAnomaly,
    duracaoMs: sim.totalDurationMs,
  });

  if (sim.pgLocksSnapshot.length > 0) {
    console.log("Snapshot pg_locks:");
    console.table(sim.pgLocksSnapshot);
  }
}

async function main() {
  if (process.argv.includes("--benchmark")) {
    await resetEnvironment();
    await runBenchmarks();
    return;
  }

  const requestedStrategy = getStrategyFromArgs();
  const strategiesToRun = requestedStrategy
    ? [requestedStrategy]
    : ["pessimistic", "optimistic"];

  for (const strategy of strategiesToRun) {
    await runCliSimulation(strategy);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error) => {
    console.error("Erro na execução do experimento:", error);
    process.exitCode = 1;
  });
}
