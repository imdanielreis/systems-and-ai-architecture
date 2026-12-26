import { snapshotGraph } from "../shared/wait-for-graph.js";
import { withEnvironment } from "./index.js";
import { simulateConcurrentWithdrawals } from "./services/withdrawal-simulator.js";

function formatWorkerView(strategy, w) {
  const pidSuffix = w.pid ? ` (${w.pid})` : "";
  const label = `Worker #${String(w.workerNum).padStart(2, "0")}${pidSuffix}`;

  if (w.success) {
    const badge = w.retries > 0 ? `SACOU (${w.retries}x)` : "SACOU";
    let detail = `Gravou R$${Number(w.writtenBalance).toFixed(2)}`;
    if (strategy === "none") {
      detail = `Leu R$${Number(w.readBalance).toFixed(2)} -> gravou R$${Number(w.writtenBalance).toFixed(2)}`;
    } else if (strategy === "pessimistic") {
      detail = `FOR UPDATE -> gravou R$${Number(w.writtenBalance).toFixed(2)}`;
    } else if (strategy === "optimistic") {
      detail = `Versão ${w.previousVersion} -> ${w.version} (${w.retries} retries)`;
    } else if (strategy === "atomic") {
      detail = `UPDATE atômico -> saldo R$${Number(w.writtenBalance).toFixed(2)} (v${w.version})`;
    }
    return { label, status: "ok", badge, detail };
  }

  if (w.timeout) {
    return { label, status: "error", badge: "LOCK TIMEOUT", detail: w.reason };
  }

  if (w.conflict) {
    return {
      label,
      status: "error",
      badge: "EXCEDEU RETRIES",
      detail: `Versão mudou em todas as ${w.retries + 1} tentativas`,
    };
  }

  const readInfo =
    typeof w.readBalance === "number"
      ? `Saldo R$${w.readBalance.toFixed(2)} (insuficiente)`
      : w.reason || "Saldo insuficiente";

  return {
    label,
    status: "wait",
    badge: "SEM SALDO",
    detail: w.retries > 0 ? `${readInfo} após ${w.retries} retries` : readInfo,
  };
}

export default {
  id: "02-pessimistic-vs-optimistic",
  articleUrl: "https://imdanielreis.dev/blog/lock-optimistic-pessimistic-no-lock-atomic-update/",
  module: "00 · Concurrency & Locks",
  title:
    "02 · Saques Concorrentes: Sem Lock vs. Pessimista vs. Otimista vs. Atômico",
  description:
    "Simula múltiplos workers tentando sacar simultaneamente da mesma conta bancária usando as implementações reais do módulo (Sem Lock, FOR UPDATE, Optimistic Version e Atomic Update).",
  inputs: [
    {
      name: "strategy",
      label: "Estratégia de Controle",
      type: "select",
      default: "pessimistic",
      options: [
        {
          value: "none",
          label: "Sem Lock (Expõe Race Condition / Lost Update)",
        },
        {
          value: "pessimistic",
          label: "Lock Pessimista (SELECT ... FOR UPDATE)",
        },
        {
          value: "optimistic",
          label: "Lock Otimista (Coluna version + Retry)",
        },
        {
          value: "atomic",
          label: "Atomic Update (UPDATE ... WHERE balance >= $1)",
        },
      ],
    },
    {
      name: "initialBalance",
      label: "Saldo Inicial (R$)",
      type: "number",
      default: 1000,
      min: 50,
      max: 1000000,
    },
    {
      name: "withdrawAmount",
      label: "Valor de Cada Saque (R$)",
      type: "number",
      default: 100,
      min: 1,
      max: 100000,
    },
    {
      name: "workers",
      label: "Workers Simultâneos",
      type: "number",
      default: 15,
      min: 2,
      max: 50,
    },
    {
      name: "thinkTimeMs",
      label: "Tempo de processamento simulado (ms)",
      type: "number",
      default: 50,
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
      name: "maxRetries",
      label: "Máximo de retries",
      type: "number",
      default: 100,
      min: 0,
      max: 500,
    },
  ],

  async run(params) {
    const sim = await withEnvironment(() =>
      simulateConcurrentWithdrawals(params),
    );

    const logs = [
      `Iniciando simulação: estratégia=${sim.strategy} | saldo=R$${sim.initialBalance} | saque=R$${sim.withdrawAmount} | workers=${sim.workers}`,
    ];

    const timeline = sim.workerResults.map((w) => {
      const view = formatWorkerView(sim.strategy, w);
      logs.push(
        `${view.label} | ${view.badge.padEnd(11)} | ${w.endMs - w.startMs}ms | ${view.detail}`,
      );
      return {
        label: view.label,
        startMs: w.startMs,
        endMs: w.endMs,
        status: view.status,
        badge: view.badge,
        detail: view.detail,
      };
    });

    let headline = `Consistência financeira preservada (${sim.approvedCount} saques aprovados, saldo final R$ ${sim.actualBalance.toFixed(2)})`;
    let detail = `Todos os ${sim.workers} workers respeitaram o saldo inicial de R$ ${sim.initialBalance.toFixed(2)} sem perda de atualizações.`;

    const failures = sim.timeoutCount + sim.conflictCount;
    if (failures) {
      headline = `${failures} pedido(s) falharam por contenção`;
      detail = `Timeouts: ${sim.timeoutCount}. Limite de retries atingido: ${sim.conflictCount}.`;
    }

    if (sim.hasAnomaly) {
      const lostAmount = Number(
        (sim.actualBalance - sim.expectedIfAllApprovedApplied).toFixed(2),
      );
      headline = `Anomalia de Concorrência! ${sim.approvedCount} saques retornaram sucesso, mas o saldo final ficou em R$ ${sim.actualBalance.toFixed(2)}`;
      detail =
        sim.strategy === "none"
          ? `Sem lock, múltiplas transações leram o mesmo saldo antigo e sobrescreveram umas às outras (Lost Update de R$ ${lostAmount.toFixed(2)}).`
          : `Saldo esperado: R$ ${sim.expectedBalance.toFixed(2)}. Versão esperada: v${1 + sim.approvedCount}. Versão encontrada: v${sim.finalVersion}.`;
    }

    return {
      verdict: {
        status: sim.hasAnomaly ? "anomaly" : failures ? "error" : "ok",
        headline,
        detail,
        expectedBalance: sim.expectedBalance,
        actualBalance: sim.actualBalance,
      },
      metrics: [
        { label: "Tempo dos saques", value: `${sim.totalDurationMs} ms` },
        {
          label: "Saques Aprovados",
          value: `${sim.approvedCount} / ${sim.workers}`,
        },
        { label: "Recusados (Sem Saldo)", value: String(sim.rejectedCount) },
        { label: "Retries Otimistas", value: String(sim.totalRetries) },
        { label: "Versão Final da Linha", value: `v${sim.finalVersion}` },
      ],
      pgLocksSnapshot: sim.pgLocksSnapshot,
      waitGraph:
        sim.strategy === "pessimistic" ||
        sim.pgLocksSnapshot.some((row) => !row.granted)
          ? snapshotGraph(sim)
          : undefined,
      timeline,
      logs,
    };
  },
};
