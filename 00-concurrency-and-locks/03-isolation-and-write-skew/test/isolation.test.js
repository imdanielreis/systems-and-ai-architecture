import assert from "node:assert/strict";
import test from "node:test";
import lab from "../lab.manifest.js";
import { withEnvironment } from "../index.js";
import { runContentionBenchmark } from "../model/contention-scenario.js";
import { runWithRetry } from "../model/retry-helper.js";

const defaults = Object.fromEntries(
  lab.inputs.map((input) => [input.name, input.default]),
);

const run = (strategy, options = {}) =>
  lab.run({ ...defaults, strategy, ...options });

test("o erro inicial consome o mesmo orçamento de retries", async () => {
  const initialError = Object.assign(new Error(), { code: "40001" });
  let attempts = 0;

  await assert.rejects(
    runWithRetry(
      async () => {
        attempts++;
        throw initialError;
      },
      { initialError, maxRetries: 2, baseDelayMs: 0 },
    ),
    { retries: 2 },
  );

  assert.equal(attempts, 2);

  await assert.rejects(
    runWithRetry(async () => {
      throw Object.assign(new Error(), { code: "55P03" });
    }),
    { retries: 0, code: "55P03" },
  );
});

test("mínimo inválido não vira Write Skew", async () => {
  await assert.rejects(run("serializable", { minOnDuty: 3 }), RangeError);
  await assert.rejects(
    run("serializable", { workers: 4, professionalsPerShift: 3 }),
    RangeError,
  );
});

test("as execuções simultâneas têm tabelas independentes", async () => {
  const results = await Promise.all(
    ["read_committed", "repeatable_read", "serializable"].map((strategy) =>
      run(strategy),
    ),
  );

  assert.deepEqual(
    results.map((r) => r.verdict.status),
    ["anomaly", "anomaly", "ok"],
  );

  for (const result of results) {
    const {
      kind,
      pids: [first, second],
      snapshots: [sample],
    } = result.waitGraph;
    assert.deepEqual(result.waitGraph.names, ["Ana", "Bruno"]);
    assert.equal(kind, "reads");
    assert.deepEqual(sample.cycle, [first, second, first]);
    assert.equal(sample.rows, result.pgLocksSnapshot);
    assert.ok(sample.rows.every((row) => row.granted));
  }
  assert.match(results[2].timeline.at(-1).detail, /refused_after_retry/);
});

test("zero retries expõe o erro sem repetir a transação", async () => {
  const result = await run("serializable", { maxRetries: 0 });
  assert.equal(result.verdict.status, "error");
  assert.equal(result.timeline.at(-1).badge, "40001 ROLLBACK");
});

for (const strategy of ["pessimistic_for_update", "lock_shift"]) {
  test(strategy + " distingue recusa e timeout", async () => {
    const result = await run(strategy);

    assert.equal(result.verdict.status, "ok");
    assert.equal(result.timeline.at(-1).badge, "RECUSADO");
    const {
      kind,
      pids: [first, second],
      snapshots: [sample],
    } = result.waitGraph;
    assert.deepEqual(result.waitGraph.names, ["Ana", "Bruno"]);
    assert.equal(kind, "waits");
    assert.deepEqual(sample.links, [{ pid: second, blocked_by: [first] }]);
    assert.deepEqual(sample.cycle, []);

    const timeout = await run(strategy, {
      lockTimeoutMs: 100,
      thinkTimeMs: 350,
    });

    assert.equal(timeout.verdict.status, "error");
    assert.ok(timeout.timeline.some((row) => row.badge === "55P03"));
  });
}

test("o mínimo é verificado por turno, inclusive com mais médicos que workers", async () => {
  await withEnvironment(async () => {
    for (const strategy of [
      "serializable",
      "pessimistic_for_update",
      "lock_shift",
    ]) {
      const result = await runContentionBenchmark({
        strategy,
        workers: 6,
        shifts: 2,
        professionalsPerShift: 4,
        minOnDuty: 2,
        quiet: true,
      });

      assert.deepEqual(
        result.coverage.map((row) => row.active),
        [2, 2],
      );

      assert.equal(result.removedCount, 4);
      assert.equal(result.refusedCount, 2);
      assert.equal(result.failedCount, 0);
      assert.equal(result.hasAnomaly, false);
    }
  });
});

test("sem saída permitida, a leitura dos dois médicos não cria ciclo", async () => {
  const result = await run("read_committed", { minOnDuty: 2 });
  const [sample] = result.waitGraph.snapshots;
  assert.deepEqual(sample.cycle, []);
  assert.ok(sample.links.every((link) => link.blocked_by.length === 0));
});

test("o benchmark com lock no turno mostra bloqueios da mesma amostra", async () => {
  const result = await run("lock_shift", { workers: 4, thinkTimeMs: 60 });
  const {
    kind,
    snapshots: [sample],
  } = result.waitGraph;
  assert.equal(kind, "waits");
  assert.equal(sample.rows, result.pgLocksSnapshot);
  assert.ok(sample.links.some((link) => link.blocked_by.length));
  assert.deepEqual(sample.cycle, []);
});
