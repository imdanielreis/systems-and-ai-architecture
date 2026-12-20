import { pathToFileURL } from "node:url";
import database from "./infra/database-postgres.js";
import postgresAccountModel from "./model/postgres-account.js";

export function withEnvironment(run) {
  return database.withLab(async () => {
    await postgresAccountModel.initialShift();
    return run();
  });
}

export function runAllScenarios(options) {
  return withEnvironment(() => runScenarios(options));
}

async function runScenarios({ workers = 10, maxRetries = 10 } = {}) {
  const classicResults = [
    await postgresAccountModel.runWriteSkewScenario("read_committed"),
    await postgresAccountModel.runWriteSkewScenario("repeatable_read"),
    await postgresAccountModel.runWriteSkewScenario("serializable"),
    await postgresAccountModel.pessimisticProfessional(),
    await postgresAccountModel.pessimisticProfessional({ lockShift: true }),
  ];

  console.log("\nResumo comparativo (cenário clássico 2 conexões):");
  console.table(
    classicResults.map((r) => ({
      cenario: r.sqlLevel,
      ativosFinal: r.activeCount,
      minimoExigido: r.minOnDuty,
      anomalia: r.hasAnomaly,
      siReadLock: r.hasSIReadLock,
      erro40001: r.serializationError?.code ?? "-",
      retries: r.retries ?? 0,
      conn1Removeu: r.removedByConn1,
      conn2Removeu: r.removedByConn2,
    })),
  );

  const contentionResults = [
    await postgresAccountModel.runContentionBenchmark({
      strategy: "serializable",
      workers,
      maxRetries,
    }),
    await postgresAccountModel.runContentionBenchmark({
      strategy: "lock_shift",
      workers,
    }),
    await postgresAccountModel.runContentionBenchmark({
      strategy: "pessimistic_for_update",
      workers,
    }),
  ];

  console.log(
    `\nResumo comparativo de latência (${workers} workers simultâneos):`,
  );
  console.table(
    contentionResults.map((r) => ({
      cenario: r.sqlLevel,
      workers: r.workers,
      ativosFinal: r.activeCount,
      anomalia: r.hasAnomaly,
      duracaoMs: r.totalDurationMs,
      p50Ms: r.latencyP50Ms,
      p95Ms: r.latencyP95Ms,
      retries40001: r.totalRetries,
      excedeuRetries: r.exceededRetriesCount,
      timeouts: r.timeoutCount,
    })),
  );

  return { classicResults, contentionResults };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runAllScenarios().catch((error) => {
    console.error("Erro na execução do experimento:", error);
    process.exitCode = 1;
  });
}
