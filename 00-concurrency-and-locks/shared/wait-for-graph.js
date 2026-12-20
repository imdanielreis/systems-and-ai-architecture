export function findCycle(rows) {
  const edges = new Map();
  for (const { pid, blocked_by } of rows) {
    if (!edges.has(pid)) edges.set(pid, new Set());
    for (const blocker of blocked_by) edges.get(pid).add(blocker);
  }
  const visited = new Set();
  const path = [];
  function visit(pid) {
    const index = path.indexOf(pid);
    if (index >= 0) return [...path.slice(index), pid];
    if (visited.has(pid)) return;
    visited.add(pid);
    path.push(pid);
    for (const next of edges.get(pid) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
  }
  for (const pid of edges.keys()) {
    const cycle = visit(pid);
    if (cycle) return cycle;
  }
  return [];
}

export function snapshotGraph(
  { pids, pgLocksSnapshot: rows, snapshotMs, access },
  names,
) {
  const links = access
    ? access.map(({ read }, i) => ({
        pid: pids[i],
        blocked_by: pids.filter(
          (_, j) => i !== j && read.includes(access[j].written),
        ),
      }))
    : rows
        .filter((row) => !row.granted && pids.includes(row.pid))
        .map(({ pid, blocked_by }) => ({
          pid,
          blocked_by: [
            ...new Set(blocked_by.filter((other) => pids.includes(other))),
          ],
        }));

  return {
    kind: access ? "reads" : "waits",
    pids,
    names,
    snapshots: [
      { elapsedMs: snapshotMs, rows, links, cycle: findCycle(links) },
    ],
  };
}
