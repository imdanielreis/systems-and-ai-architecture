const ns = "http://www.w3.org/2000/svg";

function shape(parent, tag, attrs, text) {
  const element = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs))
    element.setAttribute(key, value);
  if (text) element.textContent = text;
  parent.append(element);
  return element;
}

export function renderWaitGraph(graph, renderLocks) {
  const card = document.getElementById("wait-graph");
  card.classList.toggle("hidden", !graph);
  if (!graph) return;
  const { pids, snapshots } = graph;
  const select = card.querySelector("select");
  const svg = card.querySelector("svg");
  const summary = card.querySelector("p");
  select.replaceChildren();
  select.hidden = !snapshots.length;
  svg.style.display = snapshots.length ? "block" : "none";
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
  const label = (pid) => `T${pids.indexOf(pid) + 1}`;
  select.onchange = () => {
    const { rows, cycle } = snapshots[select.selectedIndex];
    renderLocks(rows);
    svg.replaceChildren();
    const positions = new Map(
      pids.map((pid, i) => {
        const angle = (2 * Math.PI * i) / pids.length - Math.PI / 2;
        return [
          pid,
          [260 + 187 * Math.cos(angle), 160 + 121 * Math.sin(angle)],
        ];
      }),
    );
    const edges = [];
    for (const { pid, blocked_by } of rows) {
      for (const other of blocked_by) {
        if (!positions.has(other)) continue;
        edges.push(`${label(pid)} → ${label(other)}`);
        const hot = cycle.some((id, i) => id === pid && cycle[i + 1] === other);
        const color = hot ? "var(--danger)" : "var(--accent)";
        const [x, y] = positions.get(pid);
        const [u, v] = positions.get(other);
        const angle = (Math.atan2(v - y, u - x) * 180) / Math.PI;
        const length = Math.hypot(v - y, u - x) - 25;
        const g = shape(svg, "g", {
          transform: `translate(${x} ${y}) rotate(${angle})`,
        });
        shape(g, "line", {
          x1: 23,
          y1: 5,
          x2: length,
          y2: 5,
          stroke: color,
          "stroke-width": 2,
        });
        shape(g, "path", { d: `M ${length} 5 l -10 -5 v 10 Z`, fill: color });
      }
    }
    for (const [pid, [cx, cy]] of positions) {
      const color = cycle.includes(pid) ? "var(--danger)" : "var(--accent)";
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
    summary.textContent = edges.length
      ? edges.join("   ·   ")
      : "Sem espera entre os workers.";
  };
  const cycles = snapshots.filter((sample) => sample.cycle.length);
  const candidates = cycles.length ? cycles : snapshots;
  const best = candidates.reduce((a, b) =>
    a.rows.length >= b.rows.length ? a : b,
  );
  select.selectedIndex = snapshots.indexOf(best);
  select.onchange();
}
