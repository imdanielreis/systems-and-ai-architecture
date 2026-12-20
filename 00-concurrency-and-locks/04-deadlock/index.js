import { pathToFileURL } from "node:url";
import { withLab } from "./infra/database-postgres.js";
import { runBatch } from "./models/postgres-account.js";
import { scenarios } from "./models/scenarios.js";

export async function runAllEvidence(ids = Object.keys(scenarios)) {
  if (ids.some((id) => !Object.hasOwn(scenarios, id)))
    throw new Error("Cenário inválido.");
  const size = Math.max(
    ...ids.map((id) => {
      const { requests, observer } = scenarios[id];
      return requests.length + Number(Boolean(observer));
    }),
  );
  return withLab(size, async (lab) => {
    const { rows } = await lab.monitor.query(`SELECT version(),
      current_setting('deadlock_timeout') AS deadlock_timeout,
      current_setting('max_connections') AS max_connections`);
    console.log({
      executedAt: new Date().toISOString(),
      node: process.version,
      ...rows[0],
    });
    for (const id of ids) {
      const options = scenarios[id];
      console.log(`\nCENÁRIO: ${id}. ${options.title}`);
      const start = performance.now();
      const { results, after, snapshots, ...summary } = await runBatch(
        lab,
        options,
      );
      const wallTimeMs = Math.round(performance.now() - start);
      for (const { elapsedMs, cycle, rows } of snapshots) {
        console.log(
          `${elapsedMs} ms`,
          cycle.length
            ? cycle.join(" → ")
            : rows.length
              ? "Espera sem ciclo observado"
              : "Sem espera",
        );
        if (rows.length) console.table(rows);
      }
      console.table(
        results.map(({ events, ...r }) => ({
          ...r,
          attempts: events.map((e) => `${e.code} (+${e.delay} ms)`).join(", "),
        })),
      );
      console.table(after);
      console.log({
        ...summary,
        wallTimeMs,
        lockTimeoutMs: options.lockTimeoutMs ?? 0,
      });
      if (summary.outcome !== "OK") process.exitCode = 1;
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runAllEvidence(
    process.argv.length > 2 ? process.argv.slice(2) : undefined,
  ).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
