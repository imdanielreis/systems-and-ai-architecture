import { resetEnvironment } from "./index.js";
import postgresAccount from "./model/postgres-account.js";

export default {
  id: "03-isolation-and-write-skew",
  module: "00 · Concurrency & Locks",
  title: "03 · Níveis de Isolamento e Write Skew",
  description:
    "Reproduz Write Skew em READ COMMITTED e REPEATABLE READ e compara SERIALIZABLE (SSI + Retry 40001) vs. SELECT ... FOR UPDATE sob múltiplos workers simultâneos.",
  inputs: [
    {
      name: "strategy",
      label: "Cenário / Proteção",
      type: "select",
      default: "serializable",
      options: [
        { value: "read_committed", label: "READ COMMITTED (Expõe Write Skew)" },
        { value: "repeatable_read", label: "REPEATABLE READ (Expõe Write Skew)" },
        { value: "serializable", label: "SERIALIZABLE (SSI + Retry 40001)" },
        {
          value: "pessimistic_for_update",
          label: "READ COMMITTED + FOR UPDATE (Lock Pessimista)",
        },
      ],
    },
    {
      name: "workers",
      label: "Workers Simultâneos",
      type: "number",
      default: 2,
      min: 2,
      max: 30,
    },
    {
      name: "minOnDuty",
      label: "Mínimo de médicos de plantão",
      type: "number",
      default: 1,
      min: 1,
      max: 5,
    },
    {
      name: "maxRetries",
      label: "Máximo de Retries (SERIALIZABLE 40001)",
      type: "number",
      default: 10,
      min: 0,
      max: 50,
    },
  ],

  async run(params) {
    await resetEnvironment();

    const isBenchmark = params.workers > 2;
    const result = isBenchmark
      ? await postgresAccount.runContentionBenchmark({
          strategy: params.strategy,
          workers: params.workers,
          minOnDuty: params.minOnDuty,
          maxRetries: params.maxRetries,
        })
      : params.strategy === "pessimistic_for_update"
        ? await postgresAccount.pessimisticProfessional({
            minOnDuty: params.minOnDuty,
          })
        : await postgresAccount.runWriteSkewScenario(params.strategy, {
            minOnDuty: params.minOnDuty,
            maxRetries: params.maxRetries,
          });

    let headline = `Invariante preservada (${result.activeCount} ativo(s), mínimo: ${result.minOnDuty})`;
    let detail = result.serializationError
      ? `O PostgreSQL detectou dependência cruzada (SSI) e acionou retry para SQLSTATE ${result.serializationError.code}.`
      : `A execução respeitou o mínimo de ${result.minOnDuty} médico(s) de plantão.`;

    if (result.hasAnomaly) {
      headline = `Write Skew detectado! Restaram ${result.activeCount} médico(s) de plantão (mínimo: ${result.minOnDuty})`;
      detail =
        "Os workers leram o mesmo conjunto ativo e atualizaram linhas diferentes sem conflito de escrita direta.";
    } else if (isBenchmark && result.exceededRetriesCount > 0) {
      headline = `${result.exceededRetriesCount} worker(s) excederam o limite de retries (40001)`;
      detail = `Total de retries: ${result.totalRetries}. Ativos ao final: ${result.activeCount}.`;
    }

    const metrics = isBenchmark
      ? [
          { label: "Cenário", value: result.sqlLevel },
          { label: "Workers Simultâneos", value: String(result.workers) },
          { label: "Duração Total", value: `${result.totalDurationMs} ms` },
          {
            label: "Latência P50 / P95",
            value: `${result.latencyP50Ms} ms / ${result.latencyP95Ms} ms`,
          },
          { label: "Total Retries (40001)", value: String(result.totalRetries) },
          {
            label: "Ativos ao Final",
            value: `${result.activeCount} / ${result.minOnDuty} mín.`,
          },
        ]
      : [
          { label: "Cenário", value: result.sqlLevel },
          {
            label: "Ativos ao Final",
            value: `${result.activeCount} / ${result.minOnDuty} mín.`,
          },
          {
            label: "SIReadLock em pg_locks",
            value: result.hasSIReadLock ? "Sim" : "Não",
          },
          {
            label: "Retries (40001)",
            value: String(result.retries ?? 0),
          },
          {
            label: "Remoções (conn1 / conn2)",
            value: `${result.removedByConn1 ? "Sim" : "Não"} / ${result.removedByConn2 ? "Sim" : "Não"}`,
          },
        ];

    return {
      verdict: {
        status:
          result.hasAnomaly || (isBenchmark && result.exceededRetriesCount > 0)
            ? "anomaly"
            : "ok",
        headline,
        detail,
      },
      metrics,
      pgLocksSnapshot: result.pgLocksSnapshot,
      timeline: result.timeline,
      logs: result.logs,
    };
  },
};
