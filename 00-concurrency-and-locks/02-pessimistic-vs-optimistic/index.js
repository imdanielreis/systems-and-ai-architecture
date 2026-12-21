import path from "node:path";
import { fileURLToPath } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";
import { simulateConcurrentWithdrawals } from "./services/withdrawal-simulator.js";
import { runBenchmarks } from "./benchmarks/debit-benchmark.js";

export function withEnvironment(run) {
  return database.withSchema(async () => {
    await postgresAccount.createInitialAccounts();
    return run();
  });
}

function getStrategyFromArgs() {
  const arg = process.argv.find((item) => item.startsWith("--strategy="));
  return arg ? arg.split("=")[1] : null;
}

export const articleScenario = {
  initialBalance: 1000,
  withdrawAmount: 50,
  workers: 50,
  thinkTimeMs: 50,
};

async function runCliSimulation(strategy, article, sync) {
  const sim = await simulateConcurrentWithdrawals({
    strategy,
    sync,
    ...(article ? articleScenario : {}),
  });

  console.log(`\n=== Simulação CLI (${sim.strategy}) ===`);
  console.table({
    estrategia: sim.strategy,
    saldoInicial: sim.initialBalance,
    saldoFinal: sim.actualBalance,
    saldoEsperado: sim.expectedBalance,
    aprovados: `${sim.approvedCount}/${sim.workers}`,
    recusados: sim.rejectedCount,
    timeouts: sim.timeoutCount,
    conflitosEsgotados: sim.conflictCount,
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
    const arg = process.argv.find((item) => item.startsWith("--rounds="));
    const rounds = arg ? Number(arg.split("=")[1]) : 1;
    if (!Number.isSafeInteger(rounds) || rounds < 1) {
      throw new Error("--rounds precisa ser um inteiro positivo");
    }

    return withEnvironment(async () => {
      if (rounds > 1) {
        console.log("Aquecimento");
        await runBenchmarks();
      }
      for (let i = 1; i <= rounds; i++) {
        console.log(`Rodada ${i} de ${rounds}`);
        await runBenchmarks();
      }
    });
  }

  const article = process.argv.includes("--article");
  const sync = process.argv.includes("--sync");
  const requestedStrategy = getStrategyFromArgs();
  const strategies = article
    ? Object.keys(postgresAccount.DEBIT_STRATEGIES)
    : ["pessimistic", "optimistic"];

  for (const strategy of requestedStrategy ? [requestedStrategy] : strategies) {
    await withEnvironment(() => runCliSimulation(strategy, article, sync));
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error) => {
    console.error("Erro na execução do experimento:", error);
    process.exitCode = 1;
  });
}
