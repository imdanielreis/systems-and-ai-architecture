import database from "./infra/database-postgres.js";
import postgresAccountModel from "./model/postgres-account.js";

async function main() {
  await database.dropTable();
  await database.createTable();
  await postgresAccountModel.initialShift();
  await postgresAccountModel.leaveWork("read_committed");
  await postgresAccountModel.leaveWork("repeatable_read");
  await postgresAccountModel.leaveWork("serializable");
}

main().catch((error) => {
  console.error("Erro na execução do experimento:", error);
  process.exitCode = 1;
});
