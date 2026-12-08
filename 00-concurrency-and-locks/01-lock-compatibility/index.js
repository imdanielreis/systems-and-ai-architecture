import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.seedInitialAccounts();
}

async function main() {
  const scenarios = [postgresAccount.proveConcurrentInsertLockConflict];

  for (const runScenario of scenarios) {
    await resetEnvironment();
    await runScenario();
  }
}

main().catch((error) => {
  console.error("Erro na execução do experimento:", error);
  process.exitCode = 1;
});
