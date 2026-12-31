import { renderWaitGraph } from "./wait-graph.js";

const state = {
  labs: [],
  activeLab: null,
};

const el = {
  dbStatus: document.getElementById("db-status"),
  dbStatusText: document.getElementById("db-status-text"),
  labsNav: document.getElementById("labs-nav"),
  labModule: document.getElementById("lab-module"),
  labPath: document.getElementById("lab-path"),
  labTitle: document.getElementById("lab-title"),
  labArticle: document.getElementById("lab-article"),
  labDescription: document.getElementById("lab-description"),
  form: document.getElementById("experiment-form"),
  resetBtn: document.getElementById("reset-defaults-btn"),
  runBtn: document.getElementById("run-btn"),
  runHint: document.getElementById("run-hint"),
  errorBanner: document.getElementById("error-banner"),
  resultsArea: document.getElementById("results-area"),
  verdictCard: document.getElementById("verdict-card"),
  verdictBadge: document.getElementById("verdict-badge"),
  verdictHeadline: document.getElementById("verdict-headline"),
  verdictDetail: document.getElementById("verdict-detail"),
  balanceBox: document.getElementById("verdict-balance-box"),
  expectedBalance: document.getElementById("expected-balance"),
  actualBalance: document.getElementById("actual-balance"),
  metricsGrid: document.getElementById("metrics-grid"),
  timelineCard: document.getElementById("timeline-card"),
  timelineContainer: document.getElementById("timeline-container"),
  locksCard: document.getElementById("locks-card"),
  locksTbody: document.getElementById("locks-tbody"),
  logsCard: document.getElementById("logs-card"),
  logsOutput: document.getElementById("logs-output"),
};

function formatBRL(value) {
  return Number(value).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    if (res.ok && data.ok) {
      el.dbStatus.className = "db-status online";
      el.dbStatusText.textContent = "PostgreSQL conectado";
    } else {
      throw new Error(data.error || "Falha na conexão");
    }
  } catch {
    el.dbStatus.className = "db-status offline";
    el.dbStatusText.textContent = "PostgreSQL offline (suba o Docker)";
  }
}

function renderSidebar() {
  el.labsNav.innerHTML = "";
  const grouped = new Map();

  for (const lab of state.labs) {
    const mod = lab.module || "Laboratórios";
    if (!grouped.has(mod)) grouped.set(mod, []);
    grouped.get(mod).push(lab);
  }

  for (const [moduleName, items] of grouped.entries()) {
    const groupDiv = document.createElement("div");
    const title = document.createElement("div");
    title.className = "nav-group-title";
    title.textContent = moduleName;
    groupDiv.appendChild(title);

    for (const lab of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `nav-item ${state.activeLab?.id === lab.id ? "active" : ""}`;
      btn.textContent = lab.title;
      btn.addEventListener("click", () => selectLab(lab.id));
      groupDiv.appendChild(btn);
    }

    el.labsNav.appendChild(groupDiv);
  }
}

function renderForm(lab) {
  el.form.innerHTML = "";

  for (const input of lab.inputs || []) {
    const wrapper = document.createElement("div");
    wrapper.className = "field";

    const label = document.createElement("label");
    label.setAttribute("for", `field-${input.name}`);
    label.textContent = input.label;
    wrapper.appendChild(label);

    if (input.type === "select") {
      const select = document.createElement("select");
      select.id = `field-${input.name}`;
      select.name = input.name;
      for (const opt of input.options || []) {
        const optionEl = document.createElement("option");
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        if (String(opt.value) === String(input.default)) {
          optionEl.selected = true;
        }
        select.appendChild(optionEl);
      }
      wrapper.appendChild(select);
    } else {
      const inp = document.createElement("input");
      inp.id = `field-${input.name}`;
      inp.name = input.name;
      inp.type = input.type || "text";
      inp.value = input.default ?? "";
      if (typeof input.min === "number") inp.min = String(input.min);
      if (typeof input.max === "number") inp.max = String(input.max);
      if (typeof input.step === "number") inp.step = String(input.step);
      wrapper.appendChild(inp);
    }

    if (input.help) {
      const small = document.createElement("small");
      small.textContent = input.help;
      wrapper.appendChild(small);
    }

    el.form.appendChild(wrapper);
  }
  if (lab.id === "rate-limiter") {
    const scenario = el.form.elements.namedItem("scenario");
    scenario.addEventListener("change", () => {
      el.form.querySelectorAll("input[type=number]").forEach(input => {
        input.disabled = scenario.value !== "custom";
        input.closest(".field").classList.toggle("hidden", input.disabled);
      });
      el.resultsArea.classList.add("hidden");
    });
  }
}

let unmountLab;
let selection = 0;

async function selectLab(labId) {
  const lab = state.labs.find((l) => l.id === labId) || state.labs[0];
  if (!lab) return;

  state.activeLab = lab;
  window.location.hash = lab.id;

  el.labModule.textContent = lab.module;
  el.labPath.textContent = lab.relativePath || "";
  el.labTitle.textContent = lab.title;
  el.labDescription.textContent = lab.description;
  if (el.runHint) {
    el.runHint.textContent =
      lab.runHint || "Dispara conexões reais contra o PostgreSQL";
  }
  const published = lab.articleUrl && !lab.articlePending;
  document.getElementById("article-pending").classList.toggle("hidden", !lab.articlePending);
  el.labArticle.classList.toggle("hidden", !published);
  if (published) {
    el.labArticle.href = lab.articleUrl;
    el.labArticle.setAttribute("aria-label", `Ler artigo sobre ${lab.title} (nova aba)`);
  } else {
    el.labArticle.removeAttribute("href");
    el.labArticle.removeAttribute("aria-label");
  }

  el.errorBanner.classList.add("hidden");
  el.resultsArea.classList.add("hidden");

  renderSidebar();
  const current = ++selection;
  unmountLab?.();
  unmountLab = null;
  const container = document.getElementById("browser-lab");
  const interactive = Boolean(lab.browserFiles);
  document.querySelector(".config-card").classList.toggle("hidden", interactive);
  container.classList.toggle("hidden", !interactive);
  if (!interactive) return renderForm(lab);

  container.textContent = "Carregando simulador...";
  try {
    const mod = await import(`/labs/${encodeURIComponent(lab.id)}/index.js`);
    if (current === selection) unmountLab = mod.mount(container);
  } catch (err) {
    if (current === selection) container.textContent = `Erro ao abrir simulador: ${err.message}`;
  }
}

function renderResults(result) {
  el.resultsArea.classList.remove("hidden");

  // 1. Verdict
  const verdict = result.verdict || {
    status: "ok",
    headline: "Execução concluída",
  };
  const failed = verdict.status === "error";
  el.verdictCard.className = `verdict-card ${failed || verdict.status === "anomaly" ? "anomaly" : "ok"}`;
  el.verdictBadge.textContent = failed
    ? "FALHA TÉCNICA"
    : verdict.status === "anomaly"
      ? "ANOMALIA DETECTADA"
      : "CONSISTÊNCIA / COMPORTAMENTO ESPERADO";
  el.verdictHeadline.textContent = verdict.headline;
  el.verdictDetail.textContent = verdict.detail || "";

  if (
    typeof verdict.expectedBalance === "number" &&
    typeof verdict.actualBalance === "number"
  ) {
    el.balanceBox.classList.remove("hidden");
    el.expectedBalance.textContent = formatBRL(verdict.expectedBalance);
    el.actualBalance.textContent = formatBRL(verdict.actualBalance);
  } else {
    el.balanceBox.classList.add("hidden");
  }

  // 2. Metrics
  el.metricsGrid.innerHTML = "";
  for (const m of result.metrics || []) {
    const card = document.createElement("div");
    card.className = "metric-card";
    card.innerHTML = `
      <div class="metric-label">${m.label}</div>
      <div class="metric-value">${m.value}</div>
    `;
    el.metricsGrid.appendChild(card);
  }

  renderRateMatrix(result.runs);
  // 3. Timeline
  const timeline = result.timeline || [];
  if (timeline.length > 0) {
    el.timelineCard.classList.remove("hidden");
    el.timelineContainer.innerHTML = "";
    const maxEnd = Math.max(...timeline.map((t) => t.endMs), 1);

    for (const item of timeline) {
      const leftPct = Math.max(0, (item.startMs / maxEnd) * 100);
      const widthPct = Math.max(
        1.5,
        ((item.endMs - item.startMs) / maxEnd) * 100,
      );
      const durationMs = Math.max(0, Math.round(item.endMs - item.startMs));

      const row = document.createElement("div");
      row.className = "timeline-row";
      row.innerHTML = `
        <div class="timeline-worker" title="${item.label}">${item.label}</div>
        <div class="timeline-track">
          <div
            class="timeline-bar ${item.status || "ok"}"
            style="left: ${leftPct.toFixed(2)}%; width: ${widthPct.toFixed(2)}%;"
            title="${item.detail || ""}"
          ></div>
        </div>
        <div class="timeline-info">${durationMs}ms · ${item.badge || item.status}</div>
      `;
      el.timelineContainer.appendChild(row);
    }
  } else {
    el.timelineCard.classList.add("hidden");
  }

  // 4. pg_locks Snapshot
  const locks = result.pgLocksSnapshot || [];
  renderLocks(locks);
  renderWaitGraph(result.waitGraph, renderLocks);

  // 5. Logs
  const logs = result.logs || [];
  if (logs.length > 0) {
    el.logsCard.classList.remove("hidden");
    el.logsOutput.textContent = logs.join("\n");
  } else {
    el.logsCard.classList.add("hidden");
  }
}

el.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.activeLab) return;

  el.errorBanner.classList.add("hidden");
  el.runBtn.disabled = true;
  el.runBtn.textContent = state.activeLab.runHint
    ? "⏳ Executando experimento..."
    : "⏳ Executando no PostgreSQL...";

  try {
    const formData = new FormData(el.form);
    const payload = Object.fromEntries(formData.entries());

    const res = await fetch(
      `/api/labs/${encodeURIComponent(state.activeLab.id)}/run`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Falha ao executar laboratório");
    }

    if (state.activeLab.id === data.labId) renderResults(data.result);
  } catch (err) {
    el.errorBanner.textContent = `Erro: ${err.message}`;
    el.errorBanner.classList.remove("hidden");
  } finally {
    el.runBtn.disabled = false;
    el.runBtn.textContent = "▶ Executar Experimento";
  }
});

el.resetBtn.addEventListener("click", () => {
  if (state.activeLab) renderForm(state.activeLab);
});

async function init() {
  void checkHealth();
  const res = await fetch("/api/labs");
  const data = await res.json();
  state.labs = data.labs || [];

  const hashId = window.location.hash.replace("#", "");
  const initialId = state.labs.some((l) => l.id === hashId)
    ? hashId
    : state.labs[0]?.id;
  if (initialId) selectLab(initialId);
}

init();

function renderLocks(locks) {
  if (locks.length > 0) {
    el.locksCard.classList.remove("hidden");
    el.locksTbody.innerHTML = "";
    for (const row of locks) {
      const tr = document.createElement("tr");
      if (row.granted === false) tr.className = "blocked-row";
      tr.innerHTML = `
        <td>${row.pid}</td>
        <td>${row.locktype}</td>
        <td>${row.transactionid ?? "—"}</td>
        <td>${row.blocked_by?.join(", ") || "—"}</td>
        <td>${row.table_name ?? "null"}</td>
        <td>${row.mode}</td>
        <td class="${row.granted ? "badge-true" : "badge-false"}">${row.granted}</td>
      `;
      el.locksTbody.appendChild(tr);
    }
  } else {
    el.locksCard.classList.add("hidden");
  }
}

// A largura das células não representa tempo de processamento.
function renderRateMatrix(runs) {
  document.getElementById("rate-matrix")?.remove();
  if (!runs) return;
  const panel = document.createElement("section");
  panel.id = "rate-matrix";
  panel.className = "card";
  const title = document.createElement("h3");
  title.textContent = "Chamadas por crachá";
  const note = document.createElement("p");
  note.textContent = "Cada coluna é uma tentativa. Selecione uma decisão para conferir o saldo e a espera.";
  const scroll = document.createElement("div");
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const label of ["Algoritmo", ...runs[0].steps.map((s,i) => "#" + (i+1) + " · " + s.atMs + " ms")]) {
    const th = document.createElement("th");
    th.textContent = label;
    head.append(th);
  }
  const detail = document.createElement("p");
  detail.setAttribute("aria-live","polite");
  const body = table.createTBody();
  for (const run of runs) {
    const row = body.insertRow();
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = run.name;
    row.append(th);
    run.steps.forEach((step,i) => {
      const button = document.createElement("button");
      button.textContent = step.allowed ? "200" : "429";
      button.className = step.allowed ? "admit" : "refuse";
      button.title = run.name + " · #" + (i+1) + " · " + step.atMs + " ms · saldo " +
        step.remaining + " · espera " + step.retryAfterMs + " ms";
      button.setAttribute("aria-label",button.textContent+" · "+button.title);
      const show = () => { detail.textContent = button.title; };
      for (const event of ["focus","click","mouseenter"]) button.addEventListener(event,show);
      row.insertCell().append(button);
    });
  }
  scroll.append(table);
  panel.append(title,note,scroll,detail);
  el.timelineCard.before(panel);
}
