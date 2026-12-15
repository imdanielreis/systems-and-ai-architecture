import path from "node:path";
import { fileURLToPath } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

export async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.sendInitialAccount();
}

async function main() {
  const shouldRunBenchmark = process.argv.includes("--benchmark");

  if (shouldRunBenchmark) {
    await resetEnvironment();

    await postgresAccount.runBenchmarks([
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
    ]);

    return;
  }

  await resetEnvironment();
  await postgresAccount.provePessimisticLockSerialization();
  await postgresAccount.proveOptimisticLockSerialization();
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error) => {
    console.error("Erro na execução do experimento:", error);
    process.exitCode = 1;
  });
}
