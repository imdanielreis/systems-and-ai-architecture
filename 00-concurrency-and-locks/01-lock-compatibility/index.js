import path from "node:path";
import { fileURLToPath } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

export function withEnvironment(run) {
  return database.withSchema(async () => {
    await postgresAccount.createInitialAccounts();
    return run();
  });
}

async function main() {
  const scenarios = [postgresAccount.proveConcurrentInsertLockConflict];

  for (const runScenario of scenarios) {
    await withEnvironment(runScenario);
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
