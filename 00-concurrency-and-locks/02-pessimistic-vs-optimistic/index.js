import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.sendInitialAccount();
}

async function main() {
  const shouldRunBenchmark = process.argv.includes("--benchmark");

  if (shouldRunBenchmark) {
    await resetEnvironment();
    await postgresAccount.runBenchmarks();
    return;
  }

  await resetEnvironment();
  // await postgresAccount.provePessimisticLockSerialization();
  await postgresAccount.proveOptimisticLockSerialization();
}

main().catch((error) => {
  console.error("Erro na execução do experimento:", error);
  process.exitCode = 1;
});
