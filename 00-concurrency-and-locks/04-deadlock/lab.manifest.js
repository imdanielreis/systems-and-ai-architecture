import { runScenario } from "./models/postgres-account.js";
import { scenarios } from "./models/scenarios.js";

export default {
  id: "04-deadlock",
  articleUrl: "https://imdanielreis.dev/blog/deadlocks-lock-ordering-explained/",
  module: "00 · Concurrency & Locks",
  title: "04 · Deadlocks e ordenação de locks",
  description:
    "Siga as esperas entre sessões e compare o efeito da ordenação, do retry e do CHECK.",
  inputs: [
    {
      name: "scenario",
      label: "Experimento",
      type: "select",
      default: "1A",
      options: Object.entries(scenarios).map(([value, item]) => ({
        value,
        label: `${value} · ${item.title}`,
      })),
    },
    {
      name: "thinkTimeMs",
      label: "Processamento (ms)",
      type: "number",
      default: 100,
      min: 0,
      max: 1000,
    },
    {
      name: "monitorIntervalMs",
      label: "Intervalo do monitor (ms)",
      type: "number",
      default: 100,
      min: 20,
      max: 500,
    },
  ],
  async run({ scenario, thinkTimeMs, monitorIntervalMs }) {
    const run = await runScenario(scenario, { thinkTimeMs, monitorIntervalMs });
    const label = (pid) => `T${run.pids.indexOf(pid) + 1}`;
    const names =
      scenarios[scenario].strategy === "basic"
        ? run.results.map(
            ({ from }) => run.after.find((account) => account.id === from).name,
          )
        : undefined;
    if (run.outsider) names.push("Karla");
    const best = run.snapshots.find((s) => s.cycle.length) ?? run.snapshots[0];
    const ok = run.outcome === "OK";
    return {
      verdict: {
        status: ok ? "ok" : "error",
        headline: `${scenario} · ${scenarios[scenario].title} · ${run.outcome}`,
        detail: Object.entries(run.statuses)
          .map(([key, n]) => `${key}: ${n}`)
          .join(" · "),
      },
      metrics: [
        ["Tempo dos workers", `${run.totalTimeMs} ms`],
        ["Deadlocks (40P01)", run.totalDeadlocks],
        ["Retries", run.totalRetries],
        ["Backoff sorteado", `${run.backoffMs} ms`],
        ["Amostras distintas com ciclo", run.snapshotsWithCycle],
        ["Saldos reconciliados", run.reconciled ? "Sim" : "Não"],
      ].map(([label, value]) => ({ label, value: String(value) })),
      timeline: run.results.map((r) => ({
        label: `${label(r.pid)} · ${r.from} → ${r.to}`,
        startMs: 0,
        endMs: r.elapsedMs,
        status: r.status === "COMMITTED" ? "ok" : "wait",
        badge: r.status,
        detail: `${r.cents} centavos · ${r.retries} retries`,
      })),
      pgLocksSnapshot: best?.rows ?? [],
      waitGraph: {
        kind: "waits",
        names,
        pids: run.pids,
        snapshots: run.snapshots,
      },
      logs: [
        ...run.results.map(
          (r) =>
            `${label(r.pid)} (PID ${r.pid}) · ${r.from} → ${r.to} · ${r.status} · ${JSON.stringify(r.events)}`,
        ),
        ...(run.outsider
          ? [
              `${label(run.outsider.pid)} · só travou a conta 1 · ${run.outsider.elapsedMs} ms`,
            ]
          : []),
        ...run.after.map(
          (row) => `${row.name}: R$ ${(row.cents / 100).toFixed(2)}`,
        ),
      ],
    };
  },
};
