import database from "./infra/database-postgres.js";
import postgresAccount from "./models/postgres-account.js";

export async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccount.createInitialAccounts();
}

async function main() {
  await resetEnvironment();

  await postgresAccount.pixTransfer();
}

main().catch((error) => {
  console.error("Erro na execução do experimento:", error);
  process.exitCode = 1;
});
