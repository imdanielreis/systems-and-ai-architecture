import database from "./infra/database-postgres.js";
import postgresAccountModel from "./model/postgres-account.js";

async function main() {
  await database.dropTable();
  await database.createTable();
  await postgresAccountModel.initialShift();
  await postgresAccountModel.pessimisticProfessional();
  //   await postgresAccountModel.runWriteSkewScenario("read_committed");
  //   await postgresAccountModel.runWriteSkewScenario("repeatable_read");
  //   await postgresAccountModel.runWriteSkewScenario("serializable");
}

main().catch((error) => {
  console.error("Erro na execução do experimento:", error);
  process.exitCode = 1;
});
