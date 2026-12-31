import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createFakeClock } from "./clock.js";
import { algorithms, simulate, burst, presets } from "./scenarios.js";

const workloads = [
  "cold-start",
  "burst",
  "saturated",
  "steady-state",
  "partial-expiration",
  "idle-cleanup",
  "high-cardinality",
  "memory",
];
export const scenarios = [...workloads, "boundary-burst", "accuracy"];

function prepare(make, scenario) {
  const clock = createFakeClock();
  const limiter = make(100, 1000, clock);
  const get = (i) => limiter.getPermission(i);
  const fill = (n) => {
    for (let i = 0; i < n; i++) get(i);
  };
  switch (scenario) {
    case "cold-start":
      return get;
    case "burst":
      return (i) => get(i % 1000);
    case "saturated":
      for (let i = 0; i < 100; i++) fill(1000);
      return (i) => get(i % 1000);
    case "steady-state":
      return (i) => {
        clock.advance(1);
        return get(i % 20);
      };
    case "partial-expiration":
      for (let i = 0; i < 100; i++) {
        get(0);
        clock.advance(10);
      }
      return () => {
        const result = get(0);
        clock.advance(10);
        return result;
      };
    case "idle-cleanup":
      return (i) => {
        if (i % 500 === 0) clock.advance(2000);
        return get(i);
      };
    case "high-cardinality":
      fill(50000);
      return (i) => get(i % 50000);
    default:
      throw Error("Cenário desconhecido");
  }
}

function measureMemory(make) {
  if (!global.gc) throw Error("Use --expose-gc para medir o heap");
  const clock = createFakeClock();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const limiter = make(100, 60000, clock);
  for (let i = 0; i < 5000; i++) {
    const key = "ip-" + i;
    for (let j = 0; j < 100; j++) limiter.getPermission(key);
  }
  // A referência deve continuar alcançável durante a segunda coleta.
  globalThis.benchmarkRoot = limiter;
  try {
    global.gc();
    const heapDeltaBytes = process.memoryUsage().heapUsed - before;
    return { heapDeltaBytes, bytesPerKey: heapDeltaBytes / 5000 };
  } finally {
    delete globalThis.benchmarkRoot;
  }
}

export function measure(id, scenario) {
  const { make } = algorithms.find((a) => a.id === id);
  if (scenario === "memory") return measureMemory(make);
  const iterations = 100000;
  const warm = prepare(make, scenario);
  for (let i = 0; i < 10000; i++) warm(i);
  const call = prepare(make, scenario);
  global.gc();
  let allowed = 0;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) allowed += call(i).allowed;
  const totalMs = performance.now() - start;
  const sample = prepare(make, scenario);
  const times = new Float64Array(iterations);
  global.gc();
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    sample(i);
    times[i] = (performance.now() - t) * 1000;
  }
  times.sort();
  return {
    allowed,
    denied: iterations - allowed,
    totalMs,
    opsPerSec: (iterations * 1000) / totalMs,
    avgNs: (totalMs * 1e6) / iterations,
    p50us: times[49999],
    p95us: times[94999],
    p99us: times[98999],
  };
}

export function benchmarkBoundaryBurst(limit = 5, windowMs = 1000) {
  const times = burst(limit, windowMs);
  return algorithms.map((a) => {
    const run = simulate(a, { limit, windowMs, times });
    return {
      algorithm: a.name,
      firstMs: times[0],
      secondMs: times[limit],
      first: run.steps.slice(0, limit).filter((s) => s.allowed).length,
      second: run.steps.slice(limit).filter((s) => s.allowed).length,
    };
  });
}

export function benchmarkAccuracy() {
  return ["early", "late"].flatMap((scenario) => {
    const runs = algorithms.map((a) => simulate(a, presets[scenario]));
    const reference = runs[1].steps;
    return runs.map(({ name, steps }) => ({
      scenario,
      algorithm: name,
      second: steps.slice(5).filter((s) => s.allowed).length,
      extra: steps.filter((s, i) => s.allowed && !reference[i].allowed).length,
      missing: steps.filter((s, i) => !s.allowed && reference[i].allowed)
        .length,
    }));
  });
}

export function runBenchmarks(scenario = "all", rounds = 6) {
  if (!["all", "throughput", ...scenarios].includes(scenario))
    throw Error("Cenário inválido");
  const rows = [];
  const entry = fileURLToPath(new URL("../index.js", import.meta.url));
  for (const load of workloads) {
    if (
      scenario !== "all" &&
      scenario !== load &&
      !(scenario === "throughput" && load !== "memory")
    )
      continue;
    for (let round = 0; round < rounds; round++) {
      for (let pos = 0; pos < algorithms.length; pos++) {
        const { id } = algorithms[(pos + round) % algorithms.length];
        const out = execFileSync(
          process.execPath,
          ["--expose-gc", entry, "--worker", id, load],
          { encoding: "utf8" },
        );
        rows.push({ scenario: load, round: round + 1, id, ...JSON.parse(out) });
      }
    }
  }
  return {
    rows,
    boundary: ["all", "boundary-burst"].includes(scenario)
      ? benchmarkBoundaryBurst()
      : [],
    accuracy: ["all", "accuracy"].includes(scenario) ? benchmarkAccuracy() : [],
  };
}
