import path from "node:path";
import { fileURLToPath } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

export async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.createInitialAccounts();
}

async function main() {
  const scenarios = [postgresAccount.proveConcurrentInsertLockConflict];

  for (const runScenario of scenarios) {
    await resetEnvironment();
    await runScenario();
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
