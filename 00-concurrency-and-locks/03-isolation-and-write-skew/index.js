import { pathToFileURL } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccountModel from "./model/postgres-account.js";

export async function resetEnvironment() {
  await database.dropTable();
  await database.createTable();
  await postgresAccountModel.initialShift();
}

export async function runAllScenarios() {
  await resetEnvironment();

  const results = [
    await postgresAccountModel.runWriteSkewScenario("read_committed"),
    await postgresAccountModel.runWriteSkewScenario("repeatable_read"),
    await postgresAccountModel.runWriteSkewScenario("serializable"),
    await postgresAccountModel.pessimisticProfessional(),
  ];

  console.log("\nResumo comparativo dos cenários:");
  console.table(
    results.map((r) => ({
      cenario: r.sqlLevel,
      ativosFinal: r.activeCount,
      minimoExigido: r.minOnDuty,
      anomalia: r.hasAnomaly,
      siReadLock: r.hasSIReadLock,
      erro40001: r.serializationError?.code ?? "-",
      conn1Removeu: r.removedByConn1,
      conn2Removeu: r.removedByConn2,
    })),
  );

  return results;
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runAllScenarios().catch((error) => {
    console.error("Erro na execução do experimento:", error);
    process.exitCode = 1;
  });
}
