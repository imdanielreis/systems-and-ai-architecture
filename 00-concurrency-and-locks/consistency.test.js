import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { graphLegend } from "../playground/public/wait-graph.js";
import locks from "./01-lock-compatibility/lab.manifest.js";
import debit from "./02-pessimistic-vs-optimistic/lab.manifest.js";
import { articleScenario } from "./02-pessimistic-vs-optimistic/index.js";
import account from "./02-pessimistic-vs-optimistic/models/postgres-account.js";
import shift from "./03-isolation-and-write-skew/lab.manifest.js";
import pix from "./04-deadlock/lab.manifest.js";
import { scenarios, stress } from "./04-deadlock/models/scenarios.js";

const root = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(resolve(root, path), "utf8");
const docs = "../05-architecture-rfcs-adrs/";
const adrs = [
  docs + "ADR-001-concurrency-control-account-balances.md",
  docs + "ADR-002-write-skew-and-isolation-levels.md",
  docs + "ADR-003-deadlocks-and-lock-ordering-in-postgresql.md",
];
const labs = [locks, debit, shift, pix];
const roster = JSON.parse(read(shift.id + "/docs/benchmark.json"));
const transfers = JSON.parse(read(pix.id + "/docs/benchmark.json"));
const github = "https://github.com/imdanielreis/systems-and-ai-architecture/";

function checkLinks(path) {
  for (const [, url] of read(path).matchAll(/\]\(([^ )#]+)/g)) {
    let target;
    if (url.startsWith(github)) {
      target = resolve(
        root,
        "..",
        url.slice(github.length).replace(/^(blob|tree)\/main\//, ""),
      );
    } else if (url.startsWith("/blog/") && path.includes("src/content/blog/")) {
      target = resolve(dirname(path), url.slice(6).replace(/\/$/, "") + ".md");
    } else if (!url.includes(":") && !url.startsWith("/")) {
      target = resolve(root, dirname(path), decodeURIComponent(url));
    } else continue;
    assert.ok(existsSync(target), path + " → " + url);
  }
}

function options(lab, name = "strategy") {
  return lab.inputs
    .find((input) => input.name === name)
    .options.map((option) => option.value)
    .sort();
}

function row(text, label) {
  const cells = text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .replace(/[`*]/g, "")
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .find((cells) => cells[0] === label);
  assert.ok(cells, "Linha ausente: " + label);
  return cells.slice(1);
}

const ms = (value) => value.toLocaleString("pt-BR") + " ms";
const protections = ["pessimistic_for_update", "lock_shift", "serializable"];
const variants = [
  [
    "2A",
    "UPDATE condicional, origem primeiro",
    "UPDATE condicional, origem primeiro",
  ],
  [
    "2B",
    "UPDATE condicional, ordenado",
    "UPDATE condicional, menor ID primeiro",
  ],
  [
    "3A",
    "Dois SELECT FOR UPDATE, origem primeiro",
    "Dois SELECT FOR UPDATE, origem primeiro",
  ],
  [
    "3B",
    "Dois SELECT FOR UPDATE, ordenados",
    "Dois SELECT FOR UPDATE, menor ID primeiro",
  ],
  [
    "4A",
    "Uma consulta ordenada, validação e CHECK",
    "Uma consulta com ORDER BY id FOR UPDATE",
  ],
];

function measured(id) {
  const { strategy, ordered = true } = scenarios[id];
  const result = transfers.summary.find(
    (item) => item.strategy === strategy && item.ordered === ordered,
  );
  assert.ok(result, id);
  return result;
}

test("os links locais dos READMEs e ADRs existem", () => {
  for (const file of [...adrs, docs + "README.md", "README.md"])
    checkLinks(file);
  for (const lab of labs) {
    checkLinks(lab.id + "/README.pt-BR.md");
    if (lab !== pix) checkLinks(lab.id + "/README.md");
  }
});

test("o playground oferece as disputas, saques e proteções dos artigos", () => {
  assert.deepEqual(options(locks), [
    "insert_different_pk",
    "insert_same_pk",
    "update_same_row",
  ]);
  assert.deepEqual(
    options(debit),
    Object.keys(account.DEBIT_STRATEGIES).sort(),
  );
  assert.deepEqual(
    options(shift),
    [...protections, "read_committed", "repeatable_read"].sort(),
  );
  for (const [name, value] of Object.entries(articleScenario)) {
    const { min, max } = debit.inputs.find((input) => input.name === name);
    assert.ok(value >= min && value <= max, name);
  }
});

test("os 18 cenários de Pix têm um modelo e aparecem no roteiro", () => {
  const guide = read(pix.id + "/README.pt-BR.md")
    .split("## Reproduzindo o artigo")[1]
    .split("## Benchmark")[0];
  assert.equal(options(pix, "scenario").length, 18);
  assert.deepEqual(
    [...guide.matchAll(/\b[1-7][A-D]\b/g)]
      .map((m) => m[0])
      .filter((id, i, all) => all.indexOf(id) === i)
      .sort(),
    options(pix, "scenario"),
  );
  for (const { strategy } of Object.values(scenarios))
    assert.ok(existsSync(join(root, pix.id, "models", strategy + ".js")));
  for (const id of ["1A", "1B"]) {
    assert.equal(scenarios[id].strategy, "basic");
    assert.equal(scenarios[id].ordered, id === "1B");
    assert.equal(scenarios[id].sync, id === "1A");
  }
  assert.deepEqual(scenarios["1A"].requests, scenarios["1B"].requests);
  assert.equal(scenarios["2C"].ordered, false);
  assert.equal(scenarios["2C"].maxRetries, 0);
  assert.equal(scenarios["2C"].strategy, "conditional");
  assert.equal(scenarios["5A"].observer, true);
  assert.equal(scenarios["6A"].lockTimeoutMs, 300);
  assert.equal(scenarios["6B"].lockTimeoutMs, 4000);
});

test("o ADR-002 usa os p95 medidos por turno e pausa", () => {
  for (const run of roster) {
    const label =
      run.shifts +
      " turno" +
      (run.shifts === 1 ? "" : "s") +
      ", " +
      run.thinkTimeMs +
      " ms";
    const values = protections.map((key) =>
      ms(run.summary.find((r) => r.strategy === key).p95),
    );
    assert.deepEqual(row(read(adrs[1]), label), values);
  }
});

test("os cinco Pix e os percentis do ADR-003 batem com a medição", () => {
  assert.deepEqual(stress, transfers.requests);
  for (const [id, label] of variants) {
    const r = measured(id);
    assert.deepEqual(row(read(adrs[2]), label).slice(0, 5), [
      ms(r.p50Ms),
      ms(r.p95Ms),
      ms(r.p99Ms),
      String(r.deadlocks),
      r.commits + " / " + r.refused,
    ]);
  }
});

const blog = process.env.BLOG_DIR;
const articleTest = blog ? test : test.skip;
const article = (slug) => resolve(blog, "src/content/blog", slug + ".md");
const queuePost = "postgresql-lock-queue-explained";
const debitPost = "lock-optimistic-pessimistic-no-lock-atomic-update";
const shiftPost = "write-skew-isolation-levels-explained";
const pixPost = "deadlocks-lock-ordering-explained";

articleTest("os artigos apontam para modelos e imagens existentes", () => {
  for (const [i, slug] of [
    queuePost,
    debitPost,
    shiftPost,
    pixPost,
  ].entries()) {
    const path = article(slug);
    checkLinks(path);
    assert.ok(read(path).includes("/" + labs[i].id + "/model"), slug);
  }
});

articleTest(
  "os tempos da fila e os parâmetros do cofrinho estão documentados",
  () => {
    const queue = read(article(queuePost));
    for (const time of [300, 1000, 1500])
      assert.ok(queue.includes(ms(time)), ms(time));
    const { initialBalance, withdrawAmount, workers, thinkTimeMs } =
      articleScenario;
    const post = read(article(debitPost));
    for (const value of [
      "npm run dev -- --article",
      "R$ " + initialBalance.toLocaleString("pt-BR") + " de saldo",
      "R$ " + withdrawAmount + " por saque",
      workers + " workers",
      ms(thinkTimeMs) + " de pausa",
    ])
      assert.ok(post.includes(value), value);
  },
);

articleTest(
  "as duas colunas de p95 do plantão usam as rodadas publicadas",
  () => {
    const post = read(article(shiftPost));
    const runs = [0, 5].map((delay) =>
      roster.find((r) => r.shifts === 1 && r.thinkTimeMs === delay),
    );
    for (const run of runs) {
      const cmd =
        "npm run benchmark -- " +
        [
          run.rounds,
          run.workers,
          run.professionalsPerShift,
          run.thinkTimeMs,
          run.shifts,
          run.warm,
        ].join(" ");
      for (const text of [
        post,
        read(adrs[1]),
        read(shift.id + "/README.md"),
        read(shift.id + "/README.pt-BR.md"),
      ])
        assert.ok(text.includes(cmd), cmd);
    }
    const labels = [
      "FOR UPDATE nos médicos",
      "FOR UPDATE no turno",
      "SERIALIZABLE + retry",
    ];
    protections.forEach((strategy, i) => {
      assert.deepEqual(
        row(post, labels[i]),
        runs.map((run) =>
          ms(run.summary.find((r) => r.strategy === strategy).p95),
        ),
      );
    });
  },
);

articleTest(
  "o artigo separa a primeira rodada dos cinco benchmarks de Pix",
  () => {
    const post = read(article(pixPost));
    const log = read(pix.id + "/deadlock-evidence.log");
    const single = post.indexOf("/models/single.js");
    assert.ok(single > 0);
    const pair = post.slice(0, single);
    assert.ok(pair.includes("/models/basic.js"));
    for (const id of ["1A", "1B"]) {
      const section = log.split("CENÁRIO: " + id + ".")[1].split("CENÁRIO:")[0];
      const time = section.match(/TEMPO DE PAREDE DO CENÁRIO\] (\d+)ms/)[1];
      assert.ok(pair.includes(ms(Number(time))), id);
    }
    for (const [id, , label] of variants) {
      const r = measured(id);
      assert.deepEqual(row(post, label), [String(r.deadlocks), ms(r.p95Ms)]);
    }
  },
);

test("a legenda reserva o vermelho para o ciclo de espera", () => {
  const reads = graphLegend("reads");
  const waits = graphLegend("waits");
  assert.equal(waits.dash, "none");
  assert.equal(waits.edge, "var(--accent)");
  assert.equal(waits.cycle, "var(--danger)");
  assert.match(waits.key, /Contínua/);
  assert.match(waits.cycleKey, /espera/);
  assert.match(reads.key, /Tracejada/);
  assert.match(reads.cycleKey, /leitura e escrita/);
  assert.notEqual(reads.dash, "none");
  assert.equal(reads.edge, "var(--read-edge)");
  assert.equal(reads.cycle, reads.edge);
});

test("as setas dos ADRs preservam o sentido e o tipo de dependência", () => {
  function edges(file) {
    return [...read(file).matchAll(/```mermaid\s+([\s\S]*?)```/g)].map(
      ([, diagram]) =>
        [...diagram.matchAll(/(\w+)\s+(-->|-\.->)\|[^|]+\|\s+(\w+)/g)]
          .map(([, from, arrow, to]) => [from, arrow, to].join(" "))
          .sort(),
    );
  }
  assert.deepEqual(edges(adrs[0]), [["T3 --> T2", "T4 --> T3"]]);
  assert.deepEqual(edges(adrs[1]), [
    ["Ana -.-> Bruno", "Bruno -.-> Ana"],
    ["Bruno --> Ana"],
  ]);
  assert.deepEqual(edges(adrs[2]), [
    ["Alice --> Bruno", "Bruno --> Alice", "Karla --> Bruno"],
  ]);
});

articleTest(
  "os quatro artigos mostram os grafos com os participantes de cada caso",
  () => {
    for (const [slug, graph, labels] of [
      [queuePost, "fila", ["Maria", "João"]],
      [debitPost, "saques", ["T4", "T3", "T2"]],
      [shiftPost, "leituras", ["Ana", "Bruno", "tracejadas"]],
      [shiftPost, "turno", ["Bruno", "Ana", "contínua"]],
      [pixPost, "deadlock", ["Karla", "Bruno", "Alice", "vermelho"]],
    ]) {
      const post = read(article(slug));
      const image = "grafo-" + graph + ".png";
      const match = [...post.matchAll(/!\[([^\]]+)\]\(([^)]+)\)/g)].find(
        ([, , path]) => path.endsWith("/" + image),
      );
      assert.ok(match, image);
      for (const label of labels)
        assert.ok(match[1].includes(label), image + " · " + label);
      const file = readFileSync(resolve(dirname(article(slug)), match[2]));
      assert.equal(file.toString("hex", 0, 8), "89504e470d0a1a0a", image);
    }
  },
);
