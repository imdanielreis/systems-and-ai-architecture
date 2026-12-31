import test from "node:test";
import assert from "node:assert/strict";
import lab from "../lab.manifest.js";
import {
  benchmarkBoundaryBurst,
  benchmarkAccuracy,
} from "../infra/benchmarks.js";

import { summarize } from "../index.js";

test("Uma janela de dois segundos desloca a rajada junto com a borda", () => {
  for (const row of benchmarkBoundaryBurst(5, 2000)) {
    assert.deepEqual(
      [row.firstMs, row.secondMs, row.first, row.second],
      [1800, 2000, 5, 0],
    );
  }
});

test("Compara duas distribuições com a mesma contagem anterior", () => {
  assert.deepEqual(
    benchmarkAccuracy().map((r) => r.second),
    [5, 5, 2, 3, 0, 2],
  );
});

test("O crachá do Bruno só recupera a segunda vaga em 14 segundos", async () => {
  const { runs } = await lab.run({
    scenario: "elevator",
    algorithm: "sliding-window-log",
  });
  assert.deepEqual(
    runs[0].steps.map((s) => s.retryAfterMs),
    [0, 0, 0, 1000, 0, 4000],
  );
});
test("Rejeita algoritmos e cenários desconhecidos", async () => {
  for (const params of [{ algorithm: "invalid" }, { scenario: "invalid" }])
    await assert.rejects(lab.run(params), { statusCode: 400 });
});
test("Mantém os resultados de cada algoritmo separados", async () => {
  const params = Object.fromEntries(lab.inputs.map((i) => [i.name, i.default]));
  const result = await lab.run(params);
  assert.deepEqual(
    result.runs.map((r) => r.allowed),
    [6, 4, 3],
  );
  assert.equal(result.metrics.length, 3);
});

test("A mediana conserva o sinal da variação de heap", () => {
  const rows = [-30, 10, 40, -20].map((heap, round) => ({
    scenario: "memory",
    round,
    id: "a",
    heap,
  }));
  assert.deepEqual(summarize(rows)[0].heap, { min: -30, median: -5, max: 40 });
});
