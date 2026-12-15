import { resetEnvironment } from "./index.js";
import postgresAccount from "./models/postgres-account.js";

export default {
  id: "01-lock-compatibility",
  module: "00 · Concurrency & Locks",
  title: "01 · Fila de Espera e Compatibilidade de Locks",
  description:
    "Demonstra como duas transações coexistem com RowExclusiveLock na tabela, mas entram em fila via ShareLock no transactionid quando disputam a mesma chave.",
  inputs: [
    {
      name: "scenario",
      label: "Cenário de Disputa",
      type: "select",
      default: "insert_same_pk",
      options: [
        { value: "insert_same_pk", label: "INSERT na mesma chave primária (Bloqueio + ShareLock)" },
        { value: "update_same_row", label: "UPDATE na mesma linha existente (Bloqueio de Tupla/XID)" },
        { value: "insert_different_pk", label: "INSERT em chaves diferentes (Sem contenção)" }
      ]
    },
    {
      name: "targetAccountId",
      label: "ID da Conta Alvo (conn1)",
      type: "number",
      default: 3,
      min: 1,
      max: 1000
    },
    {
      name: "holdTimeMs",
      label: "Tempo que conn1 segura a transação (ms)",
      type: "number",
      default: 1200,
      min: 200,
      max: 10000
    },
    {
      name: "lockTimeoutMs",
      label: "lock_timeout da conn2 (ms)",
      type: "number",
      default: 700,
      min: 100,
      max: 8000
    }
  ],

  async run(params) {
    await resetEnvironment();

    const {
      scenario,
      targetAccountId,
      conn2TargetId,
      conn1Pid,
      conn2Pid,
      durationMs,
      conn2Result,
      pgLocksSnapshot,
      timeline,
      logs
    } = await postgresAccount.proveLockCompatibility({
      ...params,
      silent: true
    });

    const waitingLocks = pgLocksSnapshot.filter((r) => r.granted === false);
    const isExpectedConflict = scenario !== "insert_different_pk";

    return {
      verdict: {
        status: "ok",
        headline: isExpectedConflict
          ? "Fila de espera comprovada: conn2 aguardou ShareLock no transactionid de conn1"
          : "Execução paralela sem bloqueios: ambas conexões usaram RowExclusiveLock compatíveis",
        detail: isExpectedConflict
          ? `Motivo do encerramento de conn2: ${conn2Result.reason}`
          : `Chaves distintas (${targetAccountId} e ${conn2TargetId}) não geram contenção em nível de linha.`
      },
      metrics: [
        { label: "PID conn1 / conn2", value: `${conn1Pid} / ${conn2Pid}` },
        { label: "Locks em Espera", value: String(waitingLocks.length) },
        { label: "conn2 Bloqueada?", value: conn2Result.blocked ? "Sim (Timeout)" : "Não" },
        { label: "Duração Total", value: `${durationMs} ms` }
      ],
      pgLocksSnapshot,
      timeline,
      logs
    };
  }
};
