import { writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import os from "node:os";
import { measure, runBenchmarks } from "./infra/benchmarks.js";

export function summarize(rows) {
  const groups = Map.groupBy(rows, (r) => r.scenario + "/" + r.id);
  return Array.from(groups.values(), (group) => {
    const { scenario, id } = group[0];
    const summary = { scenario, id };
    for (const key of Object.keys(group[0]).slice(3)) {
      const values = group.map((r) => r[key]).sort((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      summary[key] = {
        min: values[0],
        median: (values[mid] + values[(values.length - 1) >> 1]) / 2,
        max: values.at(-1),
      };
    }
    return summary;
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [arg, id, load] = process.argv.slice(2);
  if (arg === "--worker") {
    console.log(JSON.stringify(measure(id, load)));
  } else {
    const scenario = arg?.replace(/^--scenario=/, "") ?? "all";
    const result = runBenchmarks(scenario);
    const summary = summarize(result.rows);
    const dir = new URL("./docs/benchmarks/", import.meta.url);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      new URL(scenario + ".json", dir),
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          node: process.version,
          cpu: os.cpus()[0].model,
          arch: os.arch(),
          platform: os.platform(),
          ...result,
          summary,
        },
        null,
        2,
      ) + "\n",
    );
    if (summary.length)
      console.table(
        summary.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [
              k,
              typeof v === "string" ? v : Number(v.median.toFixed(3)),
            ]),
          ),
        ),
      );
    if (result.boundary.length) console.table(result.boundary);
    if (result.accuracy.length) console.table(result.accuracy);
  }
}
