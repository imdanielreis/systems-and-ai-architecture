import { snapshotGraph } from "../shared/wait-for-graph.js";
import { withEnvironment } from "./index.js";
import postgresAccount from "./model/postgres-account.js";

export default {
  id: "03-isolation-and-write-skew",
  articleUrl: "https://imdanielreis.dev/blog/write-skew-isolation-levels-explained/",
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
        {
          value: "repeatable_read",
          label: "REPEATABLE READ (Expõe Write Skew)",
        },
        { value: "lock_shift", label: "READ COMMITTED + FOR UPDATE (Turno)" },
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
      max: 50,
    },
    {
      name: "professionalsPerShift",
      label: "Médicos no benchmark (0 = um por worker)",
      type: "number",
      default: 0,
      min: 0,
      max: 500,
    },
    {
      name: "thinkTimeMs",
      label: "Tempo de processamento simulado (ms)",
      type: "number",
      default: 0,
      min: 0,
      max: 5000,
    },
    {
      name: "lockTimeoutMs",
      label: "Timeout de lock (ms)",
      type: "number",
      default: 3000,
      min: 100,
      max: 10000,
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
      label: "Máximo de retries",
      type: "number",
      default: 10,
      min: 0,
      max: 50,
    },
  ],

  async run(params) {
    const size =
      params.workers > 2 ? params.professionalsPerShift || params.workers : 2;
    if (size < params.workers) {
      throw new RangeError(
        "Cada worker precisa de um médico diferente no turno.",
      );
    }
    if (
      !Number.isInteger(params.minOnDuty) ||
      params.minOnDuty < 1 ||
      params.minOnDuty > size
    ) {
      throw new RangeError(
        "O mínimo precisa ficar entre 1 e o número de médicos do turno.",
      );
    }
    return withEnvironment(() => runScenario(params));
  },
};

async function runScenario(params) {
  const isBenchmark = params.workers > 2;
  const result = isBenchmark
    ? await postgresAccount.runContentionBenchmark({
        strategy: params.strategy,
        workers: params.workers,
        professionalsPerShift: params.professionalsPerShift || params.workers,
        minOnDuty: params.minOnDuty,
        maxRetries: params.maxRetries,
        thinkTimeMs: params.thinkTimeMs,
        lockTimeoutMs: params.lockTimeoutMs,
      })
    : ["pessimistic_for_update", "lock_shift"].includes(params.strategy)
      ? await postgresAccount.pessimisticProfessional({
          lockShift: params.strategy === "lock_shift",
          minOnDuty: params.minOnDuty,
          thinkTimeMs: params.thinkTimeMs ?? 300,
          lockTimeoutMs: params.lockTimeoutMs,
        })
      : await postgresAccount.runWriteSkewScenario(params.strategy, {
          minOnDuty: params.minOnDuty,
          maxRetries: params.maxRetries,
          thinkTimeMs: params.thinkTimeMs,
          lockTimeoutMs: params.lockTimeoutMs,
        });

  let headline = `Invariante preservada (${result.activeCount} ativo(s), mínimo: ${result.minOnDuty})`;
  let detail = result.serializationError
    ? `O PostgreSQL abortou uma transação (SQLSTATE ${result.serializationError.code}). A aplicação repetiu a transação e leu o plantão de novo.`
    : `A execução respeitou o mínimo de ${result.minOnDuty} médico(s) de plantão.`;

  if (result.hasAnomaly) {
    headline = `Write Skew detectado! Restaram ${result.activeCount} médico(s) de plantão (mínimo: ${result.minOnDuty})`;
    detail =
      "Os workers leram o mesmo conjunto ativo e atualizaram linhas diferentes sem conflito de escrita direta.";
  } else if (result.failedCount) {
    headline = `Invariante preservada com ${result.failedCount} falha(s) técnica(s)`;
    detail = `Timeouts: ${result.timeoutCount ?? 0}. Retries: ${result.totalRetries ?? result.retries ?? 0}. Confira a linha do tempo.`;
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
        { label: "P99", value: `${result.latencyP99Ms} ms` },
        { label: "Operações/s", value: result.throughput.toFixed(1) },
        {
          label: "Saídas / Recusas",
          value: `${result.removedCount} / ${result.refusedCount}`,
        },
        {
          label: "Backoff sorteado (soma)",
          value: `${result.totalDelayMs} ms`,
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
          value: result.hasSIReadLock ? "Sim" : "Não observado",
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
      status: result.hasAnomaly
        ? "anomaly"
        : result.failedCount
          ? "error"
          : "ok",
      headline,
      detail,
    },
    metrics: [
      ...metrics,
      { label: "Ativos no início", value: String(result.initialCount ?? 2) },
      { label: "Falhas técnicas", value: String(result.failedCount) },
      { label: "Timeouts", value: String(result.timeoutCount ?? 0) },
    ],
    pgLocksSnapshot: result.pgLocksSnapshot,
    waitGraph:
      result.access ||
      ["pessimistic_for_update", "lock_shift"].includes(params.strategy)
        ? snapshotGraph(result, isBenchmark ? undefined : ["Ana", "Bruno"])
        : undefined,
    timeline: result.timeline,
    logs: result.logs,
  };
}
