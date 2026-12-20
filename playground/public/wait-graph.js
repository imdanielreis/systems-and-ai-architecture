const ns = "http://www.w3.org/2000/svg";

function shape(parent, tag, attrs, text) {
  const element = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs))
    element.setAttribute(key, value);
  if (text) element.textContent = text;
  parent.append(element);
  return element;
}

export function graphLegend(kind) {
  if (kind === "reads") {
    return {
      edge: "var(--read-edge)",
      cycle: "var(--read-edge)",
      dash: "7 5",
      key: "Tracejada · leu a linha que o outro tentou alterar",
      cycleKey: "Ciclo de leitura e escrita",
    };
  }
  return {
    edge: "var(--accent)",
    cycle: "var(--danger)",
    dash: "none",
    key: "Contínua · espera por quem bloqueia",
    cycleKey: "Ciclo de espera",
  };
}

function drawGraph(svg, graph, rows, cycle, label) {
  const { pids, names, kind } = graph;
  const style = graphLegend(kind);
  const colorFor = (hot) => (hot ? style.cycle : style.edge);
  const order = [...pids];
  if (names && pids.length === 3) {
    const observer = pids.at(-1);
    const blocker =
      rows.find((row) => row.pid === observer)?.blocked_by[0] ?? pids[0];
    order.splice(
      0,
      3,
      observer,
      blocker,
      pids.find((pid) => pid !== observer && pid !== blocker),
    );
  }
  if (names) svg.setAttribute("viewBox", "0 0 520 108");
  const positions = new Map(
    order.map((pid, i) => {
      if (names)
        return [pid, [order.length === 2 ? 93 + 334 * i : 72 + 188 * i, 54]];
      const angle = (2 * Math.PI * i) / pids.length - Math.PI / 2;
      return [pid, [260 + 187 * Math.cos(angle), 160 + 121 * Math.sin(angle)]];
    }),
  );
  for (const { pid, blocked_by } of rows) {
    for (const other of blocked_by) {
      if (!positions.has(pid) || !positions.has(other)) continue;
      const hot = cycle.some((id, i) => id === pid && cycle[i + 1] === other);
      const color = colorFor(hot);
      const [x, y] = positions.get(pid);
      const [u, v] = positions.get(other);
      const angle = (Math.atan2(v - y, u - x) * 180) / Math.PI;
      const radius = names ? 63 : 23;
      const length = Math.hypot(v - y, u - x) - radius - 3;
      const offset = rows.some(
        (row) => row.pid === other && row.blocked_by.includes(pid),
      )
        ? 8
        : 0;
      const g = shape(svg, "g", {
        transform: `translate(${x} ${y}) rotate(${angle})`,
      });
      shape(g, "line", {
        x1: radius,
        y1: offset,
        x2: length,
        y2: offset,
        "stroke-dasharray": style.dash,
        stroke: color,
        "stroke-width": 2,
      });
      shape(g, "path", {
        d: `M ${length} ${offset} l -10 -5 v 10 Z`,
        fill: color,
      });
    }
  }
  for (const [pid, [cx, cy]] of positions) {
    const color = colorFor(cycle.includes(pid));
    if (names) {
      shape(svg, "rect", {
        x: cx - 63,
        y: cy - 30,
        width: 126,
        height: 60,
        rx: 12,
        fill: "var(--surface-2)",
        stroke: color,
        "stroke-width": 1.5,
      });
      const center = { x: cx, "text-anchor": "middle" };
      shape(
        svg,
        "text",
        {
          ...center,
          y: cy - 3,
          fill: "var(--text)",
          "font-weight": 600,
          "font-size": 15,
        },
        label(pid),
      );
      shape(
        svg,
        "text",
        { ...center, y: cy + 16, fill: "var(--text-muted)", "font-size": 12 },
        `PID ${pid}`,
      );
      continue;
    }
    shape(svg, "circle", {
      cx,
      cy,
      r: 23,
      fill: "var(--surface-2)",
      stroke: color,
    });
    shape(
      svg,
      "text",
      { x: cx, y: cy + 5, "text-anchor": "middle", fill: "var(--text)" },
      label(pid),
    );
  }
}

function drawQueue(svg, { pid, blocked_by }, label) {
  const height = 48 * blocked_by.length + 16;
  svg.setAttribute("viewBox", `0 0 520 ${height}`);
  const center = height / 2;
  const text = (id, x, y) =>
    shape(
      svg,
      "text",
      {
        x,
        y: y + 5,
        fill: "var(--text)",
        "font-size": 14,
      },
      `${label(id)} · PID ${id}`,
    );
  text(pid, 15, center);
  for (const [i, other] of blocked_by.entries()) {
    const y = 32 + i * 48;
    shape(svg, "path", {
      d: `M155 ${center} C245 ${center} 245 ${y} 345 ${y}`,
      stroke: "var(--accent)",
      fill: "none",
      "stroke-width": 2,
    });
    shape(svg, "path", { d: `M355 ${y} l-10 -5 v10 Z`, fill: "var(--accent)" });
    text(other, 370, y);
  }
}

export function renderWaitGraph(graph, renderLocks) {
  const card = document.getElementById("wait-graph");
  card.classList.toggle("hidden", !graph);
  if (!graph) {
    card.querySelector("svg").replaceChildren();
    card.querySelector(".graph-list").replaceChildren();
    return;
  }

  const { pids, snapshots } = graph;
  const reads = graph.kind === "reads";
  const select = card.querySelector(".graph-sample");
  const focus = card.querySelector(".graph-focus");
  focus.hidden = true;
  const svg = card.querySelector("svg");
  svg.setAttribute(
    "aria-label",
    reads ? "Dependências de leitura" : "Grafo de espera",
  );
  const summary = card.querySelector("p");
  const list = card.querySelector(".graph-list");
  const label = (pid) => {
    const i = pids.indexOf(pid);
    return graph.names ? `T${i + 1} · ${graph.names[i]}` : `T${i + 1}`;
  };
  card.dataset.kind = reads ? "reads" : "waits";
  card.querySelector("h3").textContent = reads
    ? "Quem leu o que o outro alterou?"
    : "Quem está esperando quem?";
  const style = graphLegend(graph.kind);
  card.querySelector(".graph-key").textContent = style.key;
  const cycleKey = card.querySelector(".cycle-key");
  cycleKey.textContent = style.cycleKey;
  cycleKey.hidden = true;
  select.replaceChildren();
  list.replaceChildren();
  svg.replaceChildren();
  select.hidden = snapshots.length < 2;
  svg.style.display = "none";
  if (!snapshots.length) {
    summary.textContent = "Nenhuma espera capturada no intervalo de coleta.";
    return;
  }

  snapshots.forEach((sample, i) => {
    select.add(
      new Option(
        `${sample.elapsedMs} ms · ${sample.cycle.length ? "ciclo" : "sem ciclo observado"}`,
        i,
      ),
    );
  });

  select.onchange = () => {
    const {
      rows,
      links = rows,
      cycle,
      elapsedMs,
    } = snapshots[select.selectedIndex];
    renderLocks(rows);
    cycleKey.hidden = !cycle.length;

    svg.replaceChildren();
    list.replaceChildren();
    const connected = links
      .filter((link) => pids.includes(link.pid))
      .map(({ pid, blocked_by }) => ({
        pid,
        blocked_by: blocked_by.filter((other) => pids.includes(other)),
      }))
      .filter((link) => link.blocked_by.length);
    const legend = pids.map((pid) => `${label(pid)} = PID ${pid}`);
    const time = elapsedMs == null ? "" : `${elapsedMs} ms · `;
    const small = pids.length <= 8;
    svg.style.display = connected.length ? "block" : "none";
    svg.setAttribute("viewBox", "0 0 520 320");
    focus.replaceChildren();
    focus.hidden = small || !connected.length;
    if (!focus.hidden) {
      connected.forEach(({ pid, blocked_by }, i) => {
        focus.add(
          new Option(`${label(pid)} · ${blocked_by.length} bloqueador(es)`, i),
        );
      });
      focus.onchange = () => {
        svg.replaceChildren();
        drawQueue(svg, connected[focus.selectedIndex], label);
      };
      focus.selectedIndex = 0;
      focus.onchange();
    }
    if (small && connected.length)
      drawGraph(svg, graph, connected, cycle, label);

    for (const { pid, blocked_by } of connected) {
      const item = document.createElement("li");
      item.textContent = `${label(pid)} → ${blocked_by.map(label).join(", ")}`;
      if (cycle.includes(pid)) item.className = "in-cycle";
      list.append(item);
    }
    const empty = reads
      ? "Nenhuma dependência cruzada."
      : "Nenhuma espera capturada.";
    summary.textContent = connected.length
      ? time +
        (graph.names
          ? reads
            ? "Reconstruído antes do primeiro commit"
            : "Amostra de pg_locks"
          : legend.join(" · "))
      : time + empty;
  };
  const cycles = snapshots.filter((sample) => sample.cycle.length);
  const candidates = cycles.length ? cycles : snapshots;
  const best = candidates.reduce((a, b) =>
    a.rows.length >= b.rows.length ? a : b,
  );
  select.selectedIndex = snapshots.indexOf(best);
  select.onchange();
}
