import { snapshotGraph } from "../shared/wait-for-graph.js";
import { withEnvironment } from "./index.js";
import postgresAccount from "./models/postgres-account.js";

export default {
  id: "01-lock-compatibility",
  articleUrl: "https://imdanielreis.dev/blog/postgresql-lock-queue-explained/",
  module: "00 · Concurrency & Locks",
  title: "01 · Fila de Espera e Compatibilidade de Locks",
  description:
    "Demonstra como duas transações coexistem com RowExclusiveLock na tabela, mas entram em fila via ShareLock no transactionid quando disputam a mesma chave.",
  inputs: [
    {
      name: "strategy",
      label: "Cenário de Disputa",
      type: "select",
      default: "insert_same_pk",
      options: [
        {
          value: "insert_same_pk",
          label: "INSERT na mesma chave primária (Bloqueio + ShareLock)",
        },
        {
          value: "update_same_row",
          label: "UPDATE na mesma linha existente (Bloqueio de Tupla/XID)",
        },
        {
          value: "insert_different_pk",
          label: "INSERT em chaves diferentes (Sem contenção)",
        },
      ],
    },
    {
      name: "targetAccountId",
      label: "ID da Conta Alvo (conn1)",
      type: "number",
      default: 3,
      min: 1,
      max: 1000,
    },
    {
      name: "decision",
      label: "Como conn1 termina?",
      type: "select",
      default: "commit",
      options: [
        { value: "commit", label: "COMMIT" },
        { value: "rollback", label: "ROLLBACK" },
      ],
    },
    {
      name: "thinkTimeMs",
      label: "Tempo de processamento simulado (ms)",
      type: "number",
      default: 1200,
      min: 0,
      max: 10000,
    },
    {
      name: "lockTimeoutMs",
      label: "Timeout de lock (ms)",
      type: "number",
      default: 700,
      min: 100,
      max: 10000,
    },
  ],

  async run(params) {
    const {
      conn1Pid,
      conn2Pid,
      durationMs,
      snapshotMs,
      conn2Result,
      pgLocksSnapshot,
      timeline,
      logs,
    } = await withEnvironment(() =>
      postgresAccount.proveLockCompatibility({
        ...params,
        rollback: params.decision === "rollback",
        silent: true,
      }),
    );

    const waitingLocks = pgLocksSnapshot.filter((r) => r.granted === false);
    const waited = waitingLocks.some(
      (row) => row.pid === conn2Pid && row.blocked_by.includes(conn1Pid),
    );

    return {
      verdict: {
        status: "ok",
        headline:
          snapshotMs == null
            ? "Sem captura de locks nesta execução"
            : waited
              ? "Na hora da captura, conn2 aguardava conn1"
              : "Nenhuma espera de conn2 por conn1 apareceu na captura",
        detail: conn2Result.reason,
      },
      metrics: [
        { label: "PID conn1 / conn2", value: `${conn1Pid} / ${conn2Pid}` },
        {
          label: "Locks em Espera",
          value: snapshotMs == null ? "—" : String(waitingLocks.length),
        },
        { label: "Resultado de conn2", value: conn2Result.outcome },
        { label: "Duração Total", value: `${durationMs} ms` },
      ],
      pgLocksSnapshot,
      waitGraph: snapshotGraph(
        {
          pids: [conn1Pid, conn2Pid],
          pgLocksSnapshot,
          snapshotMs,
        },
        ["João", "Maria"],
      ),
      timeline,
      logs,
    };
  },
};
