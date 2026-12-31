import { algorithms, presets, simulate } from "./infra/scenarios.js";

function invalid(message) {
  throw Object.assign(new RangeError(message), { statusCode: 400 });
}

export default {
  id: "rate-limiter",
  module: "01 · Distributed Systems",
  title: "Rate Limiter (3 Algoritmos)",
  description:
    "Compara Token Bucket, Sliding Window Log e Sliding Window Counter com relógio determinístico (sem precisar de PostgreSQL), exibindo requisições aceitas, bloqueios 429, remaining e retryAfterMs.",
  runHint: "Simulação em memória com createFakeClock (não usa PostgreSQL)",
  articlePending: true,
  inputs: [
    {
      name: "scenario",
      label: "Cenário",
      type: "select",
      default: "custom",
      options: [
        { value: "custom", label: "Configuração livre" },
        ...Object.entries(presets).map(([value, p]) => ({
          value,
          label: p.label,
        })),
      ],
    },
    {
      name: "algorithm",
      label: "Algoritmo",
      type: "select",
      default: "all",
      options: [
        { value: "all", label: "Comparar os 3 algoritmos" },
        { value: "token-bucket", label: "Token Bucket (BigInt)" },
        { value: "sliding-window-log", label: "Sliding Window Log" },
        { value: "sliding-window-counter", label: "Sliding Window Counter" },
      ],
    },
    {
      name: "limit",
      label: "Limite / Burst (requisições)",
      type: "number",
      default: 3,
      min: 1,
      max: 100,
    },
    {
      name: "windowMs",
      label: "Janela (ms)",
      type: "number",
      default: 1000,
      min: 100,
      max: 60000,
      step: 100,
    },
    {
      name: "requestsPerBurst",
      label: "Total de requisições simuladas",
      type: "number",
      default: 6,
      min: 1,
      max: 30,
    },
    {
      name: "advanceMs",
      label: "Intervalo entre requisições (ms)",
      type: "number",
      default: 200,
      min: 0,
      max: 10000,
      step: 50,
    },
  ],
  async run(params) {
    const { algorithm = "all", scenario = "custom" } = params;
    const selected = algorithms.filter(
      (a) => algorithm === "all" || algorithm === a.id,
    );
    if (!selected.length) invalid("Algoritmo inválido");
    if (scenario !== "custom" && !Object.hasOwn(presets, scenario))
      invalid("Cenário inválido");

    const config =
      scenario === "custom"
        ? {
            limit: Math.round(params.limit),
            windowMs: Math.round(params.windowMs),
            times: Array.from(
              { length: Math.round(params.requestsPerBurst) },
              (_, i) => i * Math.round(params.advanceMs),
            ),
          }
        : presets[scenario];
    const runs = selected.map((a) => simulate(a, config));
    return {
      verdict: {
        status: "ok",
        headline: config.label || "Simulação livre",
        detail:
          config.times.length +
          " tentativas por algoritmo · limite " +
          config.limit +
          " · janela " +
          config.windowMs +
          " ms · respostas HTTP simuladas",
      },
      metrics: runs.map((run) => ({
        label: run.name,
        value: run.allowed + " aceitas · " + run.denied + " recusadas",
      })),
      runs,
      logs: runs.flatMap((run) => [
        run.name,
        ...run.steps.map(
          (s, i) =>
            "#" +
            (i + 1) +
            " t=" +
            s.atMs +
            " ms · " +
            (s.allowed ? 200 : 429) +
            " · remaining=" +
            s.remaining +
            " · retryAfterMs=" +
            s.retryAfterMs,
        ),
      ]),
    };
  },
};
