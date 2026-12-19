import { resetEnvironment } from "./index.js";
import postgresAccount from "./model/postgres-account.js";

export default {
  id: "03-isolation-and-write-skew",
  module: "00 · Concurrency & Locks",
  title: "03 · Níveis de Isolamento e Write Skew",
  description:
    "Reproduz a anomalia de Write Skew em READ COMMITTED e REPEATABLE READ e compara as duas proteções: SERIALIZABLE (SSI / 40001) e SELECT ... FOR UPDATE.",
  inputs: [
    {
      name: "strategy",
      label: "Cenário / Proteção",
      type: "select",
      default: "serializable",
      options: [
        { value: "read_committed", label: "READ COMMITTED (Expõe Write Skew)" },
        { value: "repeatable_read", label: "REPEATABLE READ (Expõe Write Skew)" },
        { value: "serializable", label: "SERIALIZABLE (Evita com SSI / 40001)" },
        {
          value: "pessimistic_for_update",
          label: "READ COMMITTED + FOR UPDATE (Lock Pessimista)",
        },
      ],
    },
    {
      name: "minOnDuty",
      label: "Mínimo de médicos de plantão",
      type: "number",
      default: 1,
      min: 1,
      max: 2,
    },
  ],

  async run(params) {
    await resetEnvironment();

    const result =
      params.strategy === "pessimistic_for_update"
        ? await postgresAccount.pessimisticProfessional({
            minOnDuty: params.minOnDuty,
          })
        : await postgresAccount.runWriteSkewScenario(params.strategy, {
            minOnDuty: params.minOnDuty,
          });

    let headline = `Invariante preservada (${result.activeCount} ativo(s), mínimo: ${result.minOnDuty})`;
    let detail = result.serializationError
      ? `O PostgreSQL detectou dependência cruzada (SSI) e abortou conn2 com SQLSTATE ${result.serializationError.code}.`
      : `A execução respeitou o mínimo de ${result.minOnDuty} médico(s) de plantão.`;

    if (result.hasAnomaly) {
      headline = `Write Skew detectado! Restaram ${result.activeCount} médico(s) de plantão (mínimo: ${result.minOnDuty})`;
      detail =
        "conn1 e conn2 leram o mesmo conjunto ativo e atualizaram linhas diferentes sem conflito de escrita direta.";
    }

    return {
      verdict: {
        status: result.hasAnomaly ? "anomaly" : "ok",
        headline,
        detail,
      },
      metrics: [
        { label: "Cenário", value: result.sqlLevel },
        { label: "Ativos ao Final", value: `${result.activeCount} / ${result.minOnDuty} mín.` },
        { label: "SIReadLock em pg_locks", value: result.hasSIReadLock ? "Sim" : "Não" },
        { label: "Erro 40001", value: result.serializationError?.code ?? "Não" },
        { label: "Remoções (conn1 / conn2)", value: `${result.removedByConn1 ? "Sim" : "Não"} / ${result.removedByConn2 ? "Sim" : "Não"}` },
      ],
      pgLocksSnapshot: result.pgLocksSnapshot,
      timeline: result.timeline,
      logs: result.logs,
    };
  },
};
