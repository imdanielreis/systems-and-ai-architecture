(function () {
  "use strict";

  const NODE_IDS = ["N1", "N2", "N3", "N4", "N5"];
  const VALID_PRESETS = [
    "election_happy_path",
    "split_vote",
    "replication",
    "partition_2_3",
    "heal",
  ];
  const SVG_NS = "http://www.w3.org/2000/svg";

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function nextRand(state) {
    let t = (state.rngState = (state.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function randInt(state, min, max) {
    return min + Math.floor(nextRand(state) * (max - min + 1));
  }

  function parseCommand(command) {
    const raw = String(command || "")
      .trim()
      .toUpperCase();
    const depMatch = raw.match(/^(?:DEP|DEPOSITO|\+)\s*\+?\s*(\d+)$/);
    if (depMatch) return { op: "DEP", amount: Number(depMatch[1]) };
    const saqMatch = raw.match(/^(?:SAQ|SAQUE|-)\s*-?\s*(\d+)$/);
    if (saqMatch) return { op: "SAQ", amount: Number(saqMatch[1]) };
    const numMatch = raw.match(/^([+-])\s*(\d+)$/);
    if (numMatch)
      return {
        op: numMatch[1] === "+" ? "DEP" : "SAQ",
        amount: Number(numMatch[2]),
      };
    return { op: "RAW", amount: 0, raw };
  }

  function formatEntryChip(command) {
    const parsed = parseCommand(command);
    if (parsed.op === "DEP") return `+${parsed.amount}`;
    if (parsed.op === "SAQ") return `-${parsed.amount}`;
    return String(command).slice(0, 6);
  }

  function evaluateLedger(log, commitIndex) {
    let balance = 0;
    const applied = [];
    for (let i = 0; i < log.length; i++) {
      const entry = log[i];
      if (entry.index > commitIndex) break;
      const parsed = parseCommand(entry.command);
      if (parsed.op === "DEP") {
        balance += parsed.amount;
        applied.push({
          index: entry.index,
          term: entry.term,
          command: entry.command,
          commandId: entry.commandId,
          op: "DEP",
          amount: parsed.amount,
          status: "ok",
          balanceAfter: balance,
        });
      } else if (parsed.op === "SAQ") {
        if (balance >= parsed.amount) {
          balance -= parsed.amount;
          applied.push({
            index: entry.index,
            term: entry.term,
            command: entry.command,
            commandId: entry.commandId,
            op: "SAQ",
            amount: parsed.amount,
            status: "ok",
            balanceAfter: balance,
          });
        } else {
          applied.push({
            index: entry.index,
            term: entry.term,
            command: entry.command,
            commandId: entry.commandId,
            op: "SAQ",
            amount: parsed.amount,
            status: "rejected",
            reason: "saldo insuficiente",
            balanceAfter: balance,
          });
        }
      } else {
        applied.push({
          index: entry.index,
          term: entry.term,
          command: entry.command,
          commandId: entry.commandId,
          op: "RAW",
          amount: 0,
          status: "ok",
          balanceAfter: balance,
        });
      }
    }
    return {
      balance,
      applied,
      draftCount: Math.max(0, log.length - applied.length),
    };
  }

  function lastLogInfo(node) {
    if (!node.log.length) return { index: 0, term: 0 };
    const last = node.log[node.log.length - 1];
    return { index: last.index, term: last.term };
  }

  function termAt(node, index) {
    if (index <= 0) return 0;
    const entry = node.log[index - 1];
    return entry ? entry.term : -1;
  }

  function addEvent(state, kind, text, nodeId, term) {
    const id = "E" + state.nextSeq.eventId++;
    state.events.unshift({
      id,
      tick: state.tick,
      kind,
      nodeId: nodeId || null,
      term: term != null ? term : 0,
      text,
    });
    if (state.events.length > 60) state.events.length = 60;
  }

  function canReach(state, from, to) {
    for (let i = 0; i < state.network.partitions.length; i++) {
      const group = state.network.partitions[i];
      if (group.indexOf(from) !== -1) {
        return group.indexOf(to) !== -1;
      }
    }
    return false;
  }

  function getMessageLatency(state, from, to) {
    const overrides = state.config.initialVoteDelays;
    if (overrides && state.tick <= 6) {
      const key = from + "->" + to;
      if (overrides[key] != null) return overrides[key];
    }
    const idxA = NODE_IDS.indexOf(from);
    const idxB = NODE_IDS.indexOf(to);
    return Math.abs(idxA - idxB) >= 3 ? 3 : 2;
  }

  function enqueueMessage(
    state,
    from,
    to,
    type,
    term,
    payload,
    overrideLatency,
  ) {
    const latency =
      overrideLatency != null
        ? overrideLatency
        : getMessageLatency(state, from, to);
    const msg = {
      id: "M" + state.nextSeq.messageId++,
      type,
      from,
      to,
      term,
      sentAtTick: state.tick,
      deliverAtTick: state.tick + latency,
      status: "flying",
      payload: clone(payload),
    };
    state.inFlight.push(msg);
    return msg;
  }

  function makeLeaderState(node, allIds) {
    const nextIndex = {};
    const matchIndex = {};
    const nextIdx = node.log.length + 1;
    allIds.forEach((id) => {
      nextIndex[id] = nextIdx;
      matchIndex[id] = id === node.id ? node.log.length : 0;
    });
    return { nextIndex, matchIndex };
  }

  function stepDown(state, node, newTerm, reason) {
    const wasLeader = node.role === "leader";
    node.currentTerm = newTerm;
    node.role = "follower";
    node.votedFor = null;
    node.votesReceived = [];
    node.leaderState = null;
    node.electionTimer = node.electionTimeout;
    if (node.pendingReads.length) {
      node.pendingReads.forEach((pr) => {
        const res = state.clientResults.find((r) => r.id === pr.id);
        if (res && res.status === "pending") {
          res.status = "unavailable";
          res.title = "READINDEX CANCELADO";
          res.message = `${node.id} perdeu a liderança ao ver Term ${newTerm}`;
        }
      });
      node.pendingReads = [];
    }
    if (wasLeader && reason) {
      addEvent(
        state,
        "election",
        `${node.id} largou o crachá (${reason})`,
        node.id,
        newTerm,
      );
    }
  }

  function getTruthCommitted(state) {
    let bestCommit = -1;
    let bestNode = null;
    NODE_IDS.forEach((id) => {
      const n = state.nodes[id];
      if (n.commitIndex > bestCommit) {
        bestCommit = n.commitIndex;
        bestNode = n;
      }
    });
    if (!bestNode || bestCommit <= 0) {
      return {
        commitIndex: 0,
        balance: 0,
        nodeId: bestNode ? bestNode.id : "N1",
      };
    }
    const ledger = evaluateLedger(bestNode.log, bestCommit);
    return {
      commitIndex: bestCommit,
      balance: ledger.balance,
      nodeId: bestNode.id,
    };
  }

  function findActiveLeaderHint(state, preferredNodeId) {
    const group =
      state.network.partitions.find((g) => g.indexOf(preferredNodeId) !== -1) ||
      NODE_IDS;
    let best = null;
    group.forEach((id) => {
      const n = state.nodes[id];
      if (n.alive && n.role === "leader") {
        if (!best || n.currentTerm > best.currentTerm) best = n;
      }
    });
    if (best) return best.id;
    NODE_IDS.forEach((id) => {
      const n = state.nodes[id];
      if (n.alive && n.role === "leader") {
        if (!best || n.currentTerm > best.currentTerm) best = n;
      }
    });
    return best ? best.id : null;
  }

  function sendAppendEntriesToAll(state, leader, readBatchId) {
    NODE_IDS.forEach((peerId) => {
      if (peerId === leader.id) return;
      const nextIdx = leader.leaderState.nextIndex[peerId] || 1;
      const prevLogIndex = Math.max(0, nextIdx - 1);
      const prevLogTerm = termAt(leader, prevLogIndex);
      const entries = leader.log.slice(prevLogIndex);
      enqueueMessage(
        state,
        leader.id,
        peerId,
        "AppendEntries",
        leader.currentTerm,
        {
          prevLogIndex,
          prevLogTerm,
          entries,
          leaderCommit: leader.commitIndex,
          readBatchId: readBatchId || undefined,
        },
      );
    });
  }

  function startElection(state, node) {
    node.currentTerm += 1;
    node.role = "candidate";
    node.votedFor = node.id;
    node.votesReceived = [node.id];
    node.leaderState = null;
    node.electionTimeout = randInt(
      state,
      state.config.minElectionTimeout,
      state.config.maxElectionTimeout,
    );
    node.electionTimer = node.electionTimeout;

    addEvent(
      state,
      "election",
      `${node.id} abriu eleição no T${node.currentTerm} (1/${state.config.quorum} votos)`,
      node.id,
      node.currentTerm,
    );

    const last = lastLogInfo(node);
    NODE_IDS.forEach((peerId) => {
      if (peerId === node.id) return;
      enqueueMessage(state, node.id, peerId, "RequestVote", node.currentTerm, {
        lastLogIndex: last.index,
        lastLogTerm: last.term,
      });
    });
  }

  function advanceLeaderCommit(state, leader) {
    let newCommit = leader.commitIndex;
    for (let idx = leader.log.length; idx > leader.commitIndex; idx--) {
      if (leader.log[idx - 1].term !== leader.currentTerm) continue;
      let count = 0;
      NODE_IDS.forEach((id) => {
        const m =
          id === leader.id
            ? leader.log.length
            : leader.leaderState.matchIndex[id] || 0;
        if (m >= idx) count += 1;
      });
      if (count >= state.config.quorum) {
        newCommit = idx;
        break;
      }
    }

    if (newCommit > leader.commitIndex) {
      const prev = leader.commitIndex;
      leader.commitIndex = newCommit;
      const ledger = evaluateLedger(leader.log, newCommit);
      for (let i = prev; i < newCommit; i++) {
        const app = ledger.applied[i];
        if (!app) continue;
        const resultText =
          app.status === "rejected"
            ? `${leader.id} confirmou #${app.index} ${app.command}: RECUSADO (${app.reason})`
            : `${leader.id} confirmou #${app.index} ${app.command} (quórum ${state.config.quorum}/${state.config.nodeCount} · saldo R$ ${app.balanceAfter})`;
        addEvent(state, "commit", resultText, leader.id, leader.currentTerm);

        const res = state.clientResults.find((r) => r.id === app.commandId);
        if (res) {
          if (app.status === "rejected") {
            res.status = "rejected";
            res.title = `RECUSADO · ${app.command}`;
            res.message = `Confirmado em #${app.index}, mas sem saldo suficiente (saldo mantido: R$ ${app.balanceAfter})`;
          } else {
            res.status = "ok";
            res.title = `CONFIRMADO · ${app.command}`;
            res.message = `Posição #${app.index} sólida (${state.config.quorum}/${state.config.nodeCount}) · Saldo: R$ ${app.balanceAfter}`;
          }
        }
      }
    }
  }

  function handleRequestVote(state, msg, target) {
    if (msg.term < target.currentTerm) {
      enqueueMessage(
        state,
        target.id,
        msg.from,
        "RequestVoteReply",
        target.currentTerm,
        {
          voteGranted: false,
        },
      );
      return;
    }
    if (msg.term > target.currentTerm) {
      stepDown(state, target, msg.term, `viu T${msg.term} de ${msg.from}`);
    }

    const myLast = lastLogInfo(target);
    const upToDate =
      msg.payload.lastLogTerm > myLast.term ||
      (msg.payload.lastLogTerm === myLast.term &&
        msg.payload.lastLogIndex >= myLast.index);
    const canVote =
      (target.votedFor === null || target.votedFor === msg.from) && upToDate;

    if (canVote) {
      target.votedFor = msg.from;
      target.electionTimer = target.electionTimeout;
      addEvent(
        state,
        "vote",
        `${target.id} votou em ${msg.from} (T${target.currentTerm})`,
        target.id,
        target.currentTerm,
      );
    }

    enqueueMessage(
      state,
      target.id,
      msg.from,
      "RequestVoteReply",
      target.currentTerm,
      {
        voteGranted: canVote,
      },
    );
  }

  function handleRequestVoteReply(state, msg, target) {
    if (msg.term > target.currentTerm) {
      stepDown(state, target, msg.term, `viu T${msg.term} de ${msg.from}`);
      return;
    }
    if (target.role !== "candidate" || msg.term !== target.currentTerm) return;
    if (!msg.payload.voteGranted) return;
    if (target.votesReceived.indexOf(msg.from) === -1) {
      target.votesReceived.push(msg.from);
    }
    if (target.votesReceived.length >= state.config.quorum) {
      target.role = "leader";
      target.leaderState = makeLeaderState(target, NODE_IDS);
      target.heartbeatTimer = state.config.heartbeatInterval;
      if (!state.meta.electedByTerm[String(target.currentTerm)]) {
        state.meta.electedByTerm[String(target.currentTerm)] = target.id;
      } else if (
        state.meta.electedByTerm[String(target.currentTerm)] !== target.id
      ) {
        state.meta.electionViolation = `Dois líderes eleitos no T${target.currentTerm}`;
      }
      addEvent(
        state,
        "leader",
        `${target.id} atingiu ${target.votesReceived.length}/${state.config.nodeCount} votos e virou líder (T${target.currentTerm})`,
        target.id,
        target.currentTerm,
      );
      sendAppendEntriesToAll(state, target);
    } else if (
      target.votesReceived.length === 2 &&
      state.preset === "split_vote" &&
      target.currentTerm === 1
    ) {
      addEvent(
        state,
        "vote",
        `${target.id} ficou em 2/${state.config.nodeCount} (split vote em T1 — aguardando novo timeout)`,
        target.id,
        1,
      );
    }
  }

  function handleAppendEntries(state, msg, target) {
    if (msg.term < target.currentTerm) {
      enqueueMessage(
        state,
        target.id,
        msg.from,
        "AppendEntriesReply",
        target.currentTerm,
        {
          success: false,
          matchIndex: 0,
          readBatchId: msg.payload.readBatchId,
        },
      );
      return;
    }

    if (msg.term > target.currentTerm || target.role !== "follower") {
      stepDown(state, target, msg.term, `viu T${msg.term} de ${msg.from}`);
    } else {
      target.electionTimer = target.electionTimeout;
    }

    const { prevLogIndex, prevLogTerm, entries, leaderCommit, readBatchId } =
      msg.payload;
    if (prevLogIndex > 0) {
      const localTerm = termAt(target, prevLogIndex);
      if (localTerm !== prevLogTerm) {
        enqueueMessage(
          state,
          target.id,
          msg.from,
          "AppendEntriesReply",
          target.currentTerm,
          {
            success: false,
            matchIndex: Math.min(prevLogIndex - 1, target.log.length),
            readBatchId,
          },
        );
        return;
      }
    }

    let truncated = [];
    for (let i = 0; i < entries.length; i++) {
      const incoming = entries[i];
      const pos = incoming.index - 1;
      if (target.log[pos]) {
        if (target.log[pos].term !== incoming.term) {
          truncated = target.log.slice(pos);
          target.log = target.log.slice(0, pos);
          target.log.push(clone(incoming));
        }
      } else {
        target.log.push(clone(incoming));
      }
    }

    if (truncated.length) {
      truncated.forEach((old) => {
        addEvent(
          state,
          "drop",
          `${target.id} descartou rascunho #${old.index} ${old.command} (T${old.term})`,
          target.id,
          target.currentTerm,
        );
        const res = state.clientResults.find((r) => r.id === old.commandId);
        if (res && res.status === "pending") {
          res.status = "dropped";
          res.title = `DESCARTADO · ${old.command}`;
          res.message = `Nunca passou de rascunho em T${old.term}; substituído pelo log de T${target.currentTerm}`;
        }
      });
    }

    if (leaderCommit > target.commitIndex) {
      const matchedEnd = prevLogIndex + entries.length;
      const nextCommit = Math.min(leaderCommit, target.log.length, matchedEnd);
      if (nextCommit > target.commitIndex) {
        target.commitIndex = nextCommit;
      }
    }

    enqueueMessage(
      state,
      target.id,
      msg.from,
      "AppendEntriesReply",
      target.currentTerm,
      {
        success: true,
        matchIndex: target.log.length,
        readBatchId,
      },
    );
  }

  function handleAppendEntriesReply(state, msg, target) {
    if (msg.term > target.currentTerm) {
      stepDown(state, target, msg.term, `viu T${msg.term} de ${msg.from}`);
      return;
    }
    if (target.role !== "leader" || msg.term !== target.currentTerm) return;

    if (msg.payload.success) {
      const m = msg.payload.matchIndex;
      if (m > (target.leaderState.matchIndex[msg.from] || 0)) {
        target.leaderState.matchIndex[msg.from] = m;
      }
      target.leaderState.nextIndex[msg.from] = m + 1;
      advanceLeaderCommit(state, target);

      if (msg.payload.readBatchId) {
        const pending = target.pendingReads.find(
          (pr) => pr.id === msg.payload.readBatchId,
        );
        if (pending && pending.term === target.currentTerm) {
          if (pending.acks.indexOf(msg.from) === -1)
            pending.acks.push(msg.from);
          if (pending.acks.length >= state.config.quorum) {
            const ledger = evaluateLedger(target.log, pending.readIndex);
            const res = state.clientResults.find((r) => r.id === pending.id);
            if (res) {
              res.status = "ok";
              res.title = `READINDEX OK · R$ ${ledger.balance}`;
              res.message = `${target.id} confirmou maioria (${pending.acks.length}/${state.config.nodeCount}) antes de responder`;
            }
            addEvent(
              state,
              "read",
              `ReadIndex em ${target.id}: saldo R$ ${ledger.balance} confirmado (${pending.acks.length}/${state.config.nodeCount})`,
              target.id,
              target.currentTerm,
            );
            target.pendingReads = target.pendingReads.filter(
              (pr) => pr.id !== pending.id,
            );
          }
        }
      }
    } else {
      const curr = target.leaderState.nextIndex[msg.from] || 2;
      target.leaderState.nextIndex[msg.from] = Math.max(1, curr - 1);
    }
  }

  function createInitialState(preset, options) {
    const chosen =
      VALID_PRESETS.indexOf(preset) !== -1 ? preset : "partition_2_3";
    const seed = options && options.seed != null ? options.seed : 42;

    const state = {
      preset: chosen,
      tick: 0,
      tickMs: 10,
      rngState: seed >>> 0,
      config: {
        nodeCount: 5,
        quorum: 3,
        heartbeatInterval: 6,
        minElectionTimeout: 15,
        maxElectionTimeout: 28,
        messageLatency: 2,
        initialVoteDelays: null,
      },
      network: {
        partitions: [NODE_IDS.slice()],
      },
      nodes: {},
      inFlight: [],
      events: [],
      clientResults: [],
      nextSeq: { messageId: 1, commandId: 1, eventId: 1 },
      meta: { electedByTerm: {}, electionViolation: null },
    };

    const baseTimeouts = { N1: 18, N2: 22, N3: 24, N4: 26, N5: 28 };
    NODE_IDS.forEach((id) => {
      state.nodes[id] = {
        id,
        role: "follower",
        alive: true,
        currentTerm: 0,
        votedFor: null,
        log: [],
        commitIndex: 0,
        electionTimer: baseTimeouts[id],
        electionTimeout: baseTimeouts[id],
        heartbeatTimer: 6,
        votesReceived: [],
        leaderState: null,
        pendingReads: [],
      };
    });

    if (chosen === "election_happy_path") {
      state.nodes.N1.electionTimer = 4;
      state.nodes.N1.electionTimeout = 16;
      state.nodes.N2.electionTimer = 14;
      state.nodes.N3.electionTimer = 18;
      state.nodes.N4.electionTimer = 22;
      state.nodes.N5.electionTimer = 26;
      addEvent(
        state,
        "election",
        "Cluster saudável sem líder. N1 está prestes a pedir voto.",
        "N1",
        0,
      );
    } else if (chosen === "split_vote") {
      state.config.initialVoteDelays = {
        "N1->N2": 2,
        "N1->N3": 2,
        "N1->N4": 3,
        "N1->N5": 4,
        "N2->N1": 2,
        "N2->N4": 2,
        "N2->N3": 3,
        "N2->N5": 4,
      };
      state.nodes.N1.electionTimer = 4;
      state.nodes.N1.electionTimeout = 16;
      state.nodes.N2.electionTimer = 4;
      state.nodes.N2.electionTimeout = 16;
      state.nodes.N5.electionTimer = 5;
      state.nodes.N5.electionTimeout = 18;
      state.nodes.N3.electionTimer = 22;
      state.nodes.N4.electionTimer = 25;
      addEvent(
        state,
        "election",
        "Split Vote armado: N1 e N2 vão zerar no tick 4.",
        null,
        0,
      );
    } else if (chosen === "replication") {
      state.meta.electedByTerm["1"] = "N1";
      const n1 = state.nodes.N1;
      n1.role = "leader";
      n1.currentTerm = 1;
      n1.votedFor = "N1";
      n1.votesReceived = ["N1", "N2", "N3"];
      n1.heartbeatTimer = 5;
      n1.leaderState = makeLeaderState(n1, NODE_IDS);
      ["N2", "N3", "N4", "N5"].forEach((id, i) => {
        state.nodes[id].currentTerm = 1;
        state.nodes[id].votedFor = "N1";
        state.nodes[id].electionTimer = 20 + i * 2;
      });
      addEvent(
        state,
        "leader",
        "N1 é líder no T1 com extrato vazio. Envie Depositar (+100).",
        "N1",
        1,
      );
    } else if (chosen === "partition_2_3") {
      state.meta.electedByTerm["1"] = "N1";
      state.nextSeq.commandId = 2;
      const depEntry = {
        index: 1,
        term: 1,
        command: "DEP +100",
        commandId: "C1",
      };
      NODE_IDS.forEach((id) => {
        const n = state.nodes[id];
        n.currentTerm = 1;
        n.votedFor = "N1";
        n.log = [clone(depEntry)];
        n.commitIndex = 1;
      });
      state.nodes.N1.role = "leader";
      state.nodes.N1.heartbeatTimer = 3;
      state.nodes.N1.votesReceived = ["N1", "N2", "N3"];
      state.nodes.N1.leaderState = makeLeaderState(state.nodes.N1, NODE_IDS);
      NODE_IDS.forEach((id) => {
        state.nodes.N1.leaderState.matchIndex[id] = 1;
        state.nodes.N1.leaderState.nextIndex[id] = 2;
      });
      state.nodes.N2.electionTimer = 22;
      state.nodes.N3.electionTimer = 6;
      state.nodes.N4.electionTimer = 16;
      state.nodes.N5.electionTimer = 19;
      state.network.partitions = [
        ["N1", "N2"],
        ["N3", "N4", "N5"],
      ];
      addEvent(
        state,
        "partition",
        "Partição 2 | 3 ativa! Todos começam com R$ 100 confirmado.",
        null,
        1,
      );
      addEvent(
        state,
        "election",
        "N3, N4 e N5 perderam o interfone de N1 (T1).",
        "N3",
        1,
      );
    } else if (chosen === "heal") {
      state.meta.electedByTerm["1"] = "N1";
      state.meta.electedByTerm["2"] = "N3";
      state.nextSeq.commandId = 4;
      const e1 = { index: 1, term: 1, command: "DEP +100", commandId: "C1" };
      const e2Draft = {
        index: 2,
        term: 1,
        command: "SAQ -50",
        commandId: "C2",
      };
      const e2Commit = {
        index: 2,
        term: 2,
        command: "SAQ -80",
        commandId: "C3",
      };

      ["N1", "N2"].forEach((id) => {
        const n = state.nodes[id];
        n.currentTerm = 1;
        n.votedFor = "N1";
        n.log = [clone(e1), clone(e2Draft)];
        n.commitIndex = 1;
      });
      state.nodes.N1.role = "leader";
      state.nodes.N1.heartbeatTimer = 4;
      state.nodes.N1.leaderState = makeLeaderState(state.nodes.N1, NODE_IDS);
      state.nodes.N1.leaderState.matchIndex.N2 = 2;
      state.nodes.N1.leaderState.nextIndex.N2 = 3;

      ["N3", "N4", "N5"].forEach((id) => {
        const n = state.nodes[id];
        n.currentTerm = 2;
        n.votedFor = "N3";
        n.log = [clone(e1), clone(e2Commit)];
        n.commitIndex = 2;
      });
      state.nodes.N3.role = "leader";
      state.nodes.N3.heartbeatTimer = 2;
      state.nodes.N3.leaderState = makeLeaderState(state.nodes.N3, NODE_IDS);
      state.nodes.N3.leaderState.matchIndex.N4 = 2;
      state.nodes.N3.leaderState.matchIndex.N5 = 2;
      state.nodes.N3.leaderState.nextIndex.N1 = 2;
      state.nodes.N3.leaderState.nextIndex.N2 = 2;
      state.nodes.N3.leaderState.nextIndex.N4 = 3;
      state.nodes.N3.leaderState.nextIndex.N5 = 3;

      state.network.partitions = [
        ["N1", "N2"],
        ["N3", "N4", "N5"],
      ];
      state.clientResults.push({
        id: "C2",
        kind: "write",
        targetNodeId: "N1",
        command: "SAQ -50",
        status: "pending",
        tick: 0,
        title: "RASCUNHO 2/5 · SAQ -50",
        message: "Preso em N1 (T1) por falta de quórum",
      });
      state.clientResults.push({
        id: "C3",
        kind: "write",
        targetNodeId: "N3",
        command: "SAQ -80",
        status: "ok",
        tick: 0,
        title: "CONFIRMADO · SAQ -80",
        message: "Sólido em N3, N4 e N5 (T2) · Saldo real: R$ 20",
      });
      addEvent(
        state,
        "partition",
        "Cenário pronto para cura: clique em 'Curar rede' e avance.",
        null,
        2,
      );
    }

    return state;
  }

  function dispatch(prevState, action) {
    const state = clone(prevState);

    if (action.type === "CLIENT_WRITE") {
      const target = state.nodes[action.targetNodeId];
      const command = String(action.command || "")
        .trim()
        .toUpperCase();
      if (!target || !command) return state;

      const cmdId = "C" + state.nextSeq.commandId++;
      if (!target.alive) {
        state.clientResults.unshift({
          id: cmdId,
          kind: "write",
          targetNodeId: target.id,
          command,
          status: "unavailable",
          tick: state.tick,
          title: `OFFLINE · ${command}`,
          message: `${target.id} está desligado`,
        });
        addEvent(
          state,
          "drop",
          `Escrita ${command} falhou: ${target.id} offline`,
          target.id,
          target.currentTerm,
        );
        return state;
      }

      if (target.role !== "leader") {
        const hint = findActiveLeaderHint(state, target.id);
        state.clientResults.unshift({
          id: cmdId,
          kind: "write",
          targetNodeId: target.id,
          command,
          status: "rejected",
          tick: state.tick,
          title: `REDIRECIONE · ${target.id}`,
          message: `${target.id} é seguidor${hint ? ` (tente o líder ${hint})` : " (sem líder ativo)"}`,
        });
        addEvent(
          state,
          "drop",
          `${target.id} rejeitou ${command} (não é líder)`,
          target.id,
          target.currentTerm,
        );
        return state;
      }

      const entry = {
        index: target.log.length + 1,
        term: target.currentTerm,
        command,
        commandId: cmdId,
      };
      target.log.push(entry);
      target.leaderState.matchIndex[target.id] = entry.index;
      target.heartbeatTimer = state.config.heartbeatInterval;

      state.clientResults.unshift({
        id: cmdId,
        kind: "write",
        targetNodeId: target.id,
        command,
        status: "pending",
        tick: state.tick,
        title: `RASCUNHO · ${command}`,
        message: `Posição #${entry.index} em ${target.id} (T${target.currentTerm}) aguardando ${state.config.quorum}/${state.config.nodeCount}`,
      });
      addEvent(
        state,
        "append",
        `${target.id} anotou rascunho #${entry.index} ${command} (replicando)`,
        target.id,
        target.currentTerm,
      );
      sendAppendEntriesToAll(state, target);
      return state;
    }

    if (action.type === "CLIENT_READ") {
      const target = state.nodes[action.targetNodeId];
      const mode = action.mode === "read_index" ? "read_index" : "local";
      const readId = "R" + state.nextSeq.commandId++;
      if (!target || !target.alive) {
        state.clientResults.unshift({
          id: readId,
          kind: "read",
          targetNodeId: action.targetNodeId,
          status: "unavailable",
          tick: state.tick,
          title: "OFFLINE · Leitura",
          message: `${action.targetNodeId} está desligado`,
        });
        return state;
      }

      const truth = getTruthCommitted(state);
      const local = evaluateLedger(target.log, target.commitIndex);

      if (mode === "local") {
        const isStale = target.commitIndex < truth.commitIndex;
        state.clientResults.unshift({
          id: readId,
          kind: "read",
          targetNodeId: target.id,
          status: isStale ? "stale" : "ok",
          tick: state.tick,
          title: isStale
            ? `ERRADO (LOCAL) · R$ ${local.balance}`
            : `OK (LOCAL) · R$ ${local.balance}`,
          message: isStale
            ? `${target.id} devolveu saldo velho! Real confirmado: R$ ${truth.balance} (${truth.nodeId})`
            : `${target.id} leu memória local (commit #${target.commitIndex})`,
        });
        addEvent(
          state,
          "read",
          isStale
            ? `Leitura Local em ${target.id}: ERRADO R$ ${local.balance} (real R$ ${truth.balance})`
            : `Leitura Local em ${target.id}: R$ ${local.balance}`,
          target.id,
          target.currentTerm,
        );
        return state;
      }

      if (target.role !== "leader") {
        const hint = findActiveLeaderHint(state, target.id);
        state.clientResults.unshift({
          id: readId,
          kind: "read",
          targetNodeId: target.id,
          status: "rejected",
          tick: state.tick,
          title: `READINDEX · Não é líder`,
          message: `Consulte o líder${hint ? ` (${hint})` : ""} para leitura linearizável`,
        });
        return state;
      }

      target.pendingReads.push({
        id: readId,
        readIndex: target.commitIndex,
        acks: [target.id],
        mode: "read_index",
        term: target.currentTerm,
        expiresAtTick: state.tick + 10,
      });
      state.clientResults.unshift({
        id: readId,
        kind: "read",
        targetNodeId: target.id,
        status: "pending",
        tick: state.tick,
        title: "READINDEX · Checando quórum",
        message: `${target.id} disparou heartbeat para confirmar maioria (${state.config.quorum}/${state.config.nodeCount})`,
      });
      addEvent(
        state,
        "read",
        `${target.id} iniciou ReadIndex (confirmando liderança)`,
        target.id,
        target.currentTerm,
      );
      sendAppendEntriesToAll(state, target, readId);
      return state;
    }

    if (action.type === "KILL_NODE") {
      const node = state.nodes[action.nodeId];
      if (!node || !node.alive) return state;
      node.alive = false;
      node.pendingReads = [];
      addEvent(
        state,
        "drop",
        `${node.id} caiu (offline)`,
        node.id,
        node.currentTerm,
      );
      return state;
    }

    if (action.type === "RESTART_NODE") {
      const node = state.nodes[action.nodeId];
      if (!node || node.alive) return state;
      node.alive = true;
      node.role = "follower";
      node.leaderState = null;
      node.votesReceived = [];
      node.electionTimer = node.electionTimeout;
      addEvent(
        state,
        "election",
        `${node.id} voltou online como seguidor (T${node.currentTerm})`,
        node.id,
        node.currentTerm,
      );
      return state;
    }

    if (action.type === "SET_PARTITION") {
      state.network.partitions = clone(
        action.groups || [
          ["N1", "N2"],
          ["N3", "N4", "N5"],
        ],
      );
      addEvent(
        state,
        "partition",
        "Rede partida em 2 | 3 (N1,N2 separados de N3,N4,N5)",
        null,
        0,
      );
      return state;
    }

    if (action.type === "HEAL_PARTITION") {
      state.network.partitions = [NODE_IDS.slice()];
      addEvent(
        state,
        "partition",
        "Rede curada! Os 5 balcões voltaram a se enxergar.",
        null,
        0,
      );
      return state;
    }

    return state;
  }

  function tick(prevState) {
    const state = clone(prevState);
    state.tick += 1;

    state.inFlight = state.inFlight.filter((m) => {
      if (m.status === "flying") return true;
      return state.tick - m.deliverAtTick <= 2;
    });

    const due = state.inFlight.filter(
      (m) => m.status === "flying" && m.deliverAtTick <= state.tick,
    );
    due.forEach((msg) => {
      const target = state.nodes[msg.to];
      if (!target || !target.alive || !canReach(state, msg.from, msg.to)) {
        msg.status = "dropped";
        if (
          msg.type === "AppendEntries" &&
          msg.payload.entries &&
          msg.payload.entries.length
        ) {
          addEvent(
            state,
            "drop",
            `${msg.from} → ${msg.to} bloqueada (partição/offline)`,
            msg.from,
            msg.term,
          );
        }
        return;
      }
      msg.status = "delivered";
      if (msg.type === "RequestVote") handleRequestVote(state, msg, target);
      else if (msg.type === "RequestVoteReply")
        handleRequestVoteReply(state, msg, target);
      else if (msg.type === "AppendEntries")
        handleAppendEntries(state, msg, target);
      else if (msg.type === "AppendEntriesReply")
        handleAppendEntriesReply(state, msg, target);
    });

    NODE_IDS.forEach((id) => {
      const node = state.nodes[id];
      if (!node.alive) return;

      if (node.role === "leader") {
        node.heartbeatTimer -= 1;
        if (node.heartbeatTimer <= 0) {
          node.heartbeatTimer = state.config.heartbeatInterval;
          sendAppendEntriesToAll(state, node);
        }
      } else {
        node.electionTimer -= 1;
        if (node.electionTimer <= 0) {
          startElection(state, node);
        }
      }

      if (node.pendingReads.length) {
        const keep = [];
        node.pendingReads.forEach((pr) => {
          if (state.tick >= pr.expiresAtTick) {
            const res = state.clientResults.find((r) => r.id === pr.id);
            if (res) {
              res.status = "unavailable";
              res.title = "INDISPONÍVEL · Sem quórum";
              res.message = `${node.id} só ouviu ${pr.acks.length}/${state.config.nodeCount}; recusou devolver saldo velho`;
            }
            addEvent(
              state,
              "read",
              `ReadIndex em ${node.id} abortado (${pr.acks.length}/${state.config.nodeCount} — sem quórum)`,
              node.id,
              node.currentTerm,
            );
          } else {
            keep.push(pr);
          }
        });
        node.pendingReads = keep;
      }
    });

    return state;
  }

  function checkInvariants(state) {
    const violations = [];
    const activeLeaders = [];
    const leaderTerms = {};
    let electionSafety = !state.meta.electionViolation;
    if (state.meta.electionViolation)
      violations.push(state.meta.electionViolation);

    NODE_IDS.forEach((id) => {
      const n = state.nodes[id];
      if (n.alive && n.role === "leader") {
        activeLeaders.push({ nodeId: n.id, term: n.currentTerm });
        if (leaderTerms[n.currentTerm]) {
          electionSafety = false;
          violations.push(`Dois líderes no T${n.currentTerm}`);
        }
        leaderTerms[n.currentTerm] = n.id;
      }
    });

    let logMatching = true;
    let stateMachineSafety = true;

    for (let a = 0; a < NODE_IDS.length; a++) {
      for (let b = a + 1; b < NODE_IDS.length; b++) {
        const na = state.nodes[NODE_IDS[a]];
        const nb = state.nodes[NODE_IDS[b]];
        const minLen = Math.min(na.log.length, nb.log.length);
        for (let i = 0; i < minLen; i++) {
          if (
            na.log[i].term === nb.log[i].term &&
            na.log[i].command !== nb.log[i].command
          ) {
            logMatching = false;
            violations.push(`Log divergente em #${i + 1} (T${na.log[i].term})`);
          }
        }
        const minCommit = Math.min(na.commitIndex, nb.commitIndex);
        for (let i = 0; i < minCommit; i++) {
          const ea = na.log[i];
          const eb = nb.log[i];
          if (!ea || !eb || ea.term !== eb.term || ea.command !== eb.command) {
            stateMachineSafety = false;
            violations.push(
              `Commit conflitante em #${i + 1} (${na.id} vs ${nb.id})`,
            );
          }
        }
      }
    }

    return {
      activeLeaders,
      electionSafety,
      logMatching,
      stateMachineSafety,
      ok: electionSafety && logMatching && stateMachineSafety,
      violations,
    };
  }

  function createTimeline(initialState) {
    let current = clone(initialState);
    const history = [];
    const MAX_HISTORY = 240;

    return {
      getState: () => current,
      canRewind: () => history.length > 0,
      step() {
        history.push(clone(current));
        if (history.length > MAX_HISTORY) history.shift();
        current = tick(current);
        return current;
      },
      rewind() {
        if (!history.length) return current;
        current = history.pop();
        return current;
      },
      dispatch(action) {
        history.push(clone(current));
        if (history.length > MAX_HISTORY) history.shift();
        current = dispatch(current, action);
        return current;
      },
      reset(nextState) {
        history.length = 0;
        current = clone(nextState);
        return current;
      },
    };
  }

  function computeNodePositions(state) {
    if (state.network.partitions.length === 1) {
      return {
        N1: { x: 380, y: 76 },
        N2: { x: 618, y: 192 },
        N3: { x: 525, y: 355 },
        N4: { x: 235, y: 355 },
        N5: { x: 142, y: 192 },
      };
    }
    const left = state.network.partitions[0] || [];
    const right = state.network.partitions[1] || [];
    const pos = {};
    if (left.length === 2) {
      pos[left[0]] = { x: 170, y: 112 };
      pos[left[1]] = { x: 170, y: 302 };
    } else {
      left.forEach((id, i) => {
        pos[id] = { x: 170, y: 90 + i * 115 };
      });
    }
    if (right.length === 3) {
      pos[right[0]] = { x: 550, y: 92 };
      pos[right[1]] = { x: 455, y: 312 };
      pos[right[2]] = { x: 645, y: 312 };
    } else {
      right.forEach((id, i) => {
        pos[id] = { x: 550, y: 90 + i * 115 };
      });
    }
    NODE_IDS.forEach((id, i) => {
      if (!pos[id]) pos[id] = { x: 160 + i * 110, y: 200 };
    });
    return pos;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach((k) =>
      el.setAttribute(k, String(attrs[k])),
    );
    return el;
  }

  function renderSvg(svg, state, onToggleNode) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const pos = computeNodePositions(state);
    const isPartitioned = state.network.partitions.length > 1;
    const truth = getTruthCommitted(state);

    const cablesGroup = svgEl("g", {});
    NODE_IDS.forEach((a, i) => {
      for (let j = i + 1; j < NODE_IDS.length; j++) {
        const b = NODE_IDS[j];
        if (!canReach(state, a, b)) continue;
        cablesGroup.appendChild(
          svgEl("line", {
            x1: pos[a].x,
            y1: pos[a].y,
            x2: pos[b].x,
            y2: pos[b].y,
            stroke: "var(--rs-cable)",
            "stroke-width": 1.35,
            "stroke-opacity": 0.45,
          }),
        );
      }
    });
    svg.appendChild(cablesGroup);

    if (isPartitioned) {
      svg.appendChild(
        svgEl("line", {
          x1: 340,
          y1: 42,
          x2: 340,
          y2: 454,
          stroke: "var(--rs-red)",
          "stroke-width": 2,
          "stroke-dasharray": "6 5",
        }),
      );
      const pill = svgEl("rect", {
        x: 282,
        y: 12,
        width: 116,
        height: 24,
        rx: 12,
        fill: "var(--rs-red-soft)",
        stroke: "var(--rs-red)",
        "stroke-width": 1.3,
      });
      svg.appendChild(pill);
      const pt = svgEl("text", {
        x: 340,
        y: 28,
        "text-anchor": "middle",
        "font-size": 11.5,
        "font-weight": 700,
        fill: "var(--rs-red)",
      });
      pt.textContent = `Partição ${state.network.partitions[0].length} | ${state.network.partitions[1].length}`;
      svg.appendChild(pt);
    }

    const msgGroup = svgEl("g", {});
    state.inFlight.forEach((msg) => {
      const from = pos[msg.from];
      const to = pos[msg.to];
      if (!from || !to) return;

      const total = Math.max(1, msg.deliverAtTick - msg.sentAtTick);
      const rawProgress = (state.tick - msg.sentAtTick) / total;
      const t = Math.max(0.08, Math.min(0.92, rawProgress));

      let x = from.x + (to.x - from.x) * t;
      let y = from.y + (to.y - from.y) * t;

      const color =
        msg.status === "dropped"
          ? "var(--rs-red)"
          : msg.type === "RequestVote" || msg.type === "RequestVoteReply"
            ? "var(--rs-primary)"
            : msg.payload.entries && msg.payload.entries.length
              ? "var(--rs-emerald)"
              : "var(--rs-amber)";

      if (msg.status === "dropped") {
        if (isPartitioned && !canReach(state, msg.from, msg.to)) {
          const hitT = (340 - from.x) / (to.x - from.x || 1);
          if (hitT > 0 && hitT < 1) {
            x = 340;
            y = from.y + (to.y - from.y) * hitT;
          }
        }
        msgGroup.appendChild(
          svgEl("line", {
            x1: from.x,
            y1: from.y,
            x2: x,
            y2: y,
            stroke: "var(--rs-red)",
            "stroke-width": 1.6,
            "stroke-dasharray": "4 3",
            opacity: 0.75,
          }),
        );
        const cross = svgEl("text", {
          x,
          y: y + 5,
          "text-anchor": "middle",
          "font-size": 16,
          "font-weight": 800,
          fill: "var(--rs-red)",
        });
        cross.textContent = "×";
        msgGroup.appendChild(cross);
        return;
      }

      if (msg.status !== "flying") return;

      const isReply = msg.type.indexOf("Reply") !== -1;
      const label =
        msg.type === "RequestVote"
          ? "Vote"
          : msg.type === "RequestVoteReply"
            ? msg.payload.voteGranted
              ? "Sim"
              : "Não"
            : msg.type === "AppendEntries"
              ? msg.payload.entries && msg.payload.entries.length
                ? "AE+"
                : "HB"
              : msg.payload.success
                ? "ACK"
                : "NAK";

      msgGroup.appendChild(
        svgEl("circle", {
          cx: x,
          cy: y,
          r: isReply ? 9 : 11,
          fill: isReply ? "var(--rs-bg)" : color,
          stroke: color,
          "stroke-width": 1.8,
        }),
      );
      const lbl = svgEl("text", {
        x,
        y: y + 3.2,
        "text-anchor": "middle",
        "font-size": 7.5,
        "font-weight": 800,
        fill: isReply ? color : "#ffffff",
      });
      lbl.textContent = label;
      msgGroup.appendChild(lbl);
    });
    svg.appendChild(msgGroup);

    NODE_IDS.forEach((id) => {
      const node = state.nodes[id];
      const p = pos[id];
      const g = svgEl("g", { class: "raft-sim-node-group" });
      g.addEventListener("click", () => onToggleNode(id));

      const ringR = 40;
      const circ = 2 * Math.PI * ringR;
      const ratio = node.alive
        ? node.role === "leader"
          ? Math.max(0, node.heartbeatTimer / state.config.heartbeatInterval)
          : Math.max(0, node.electionTimer / Math.max(1, node.electionTimeout))
        : 0;

      const strokeColor = !node.alive
        ? "var(--rs-border-strong)"
        : node.role === "leader"
          ? "var(--rs-amber)"
          : node.role === "candidate"
            ? "var(--rs-primary)"
            : "#60a5fa";

      const fillTint = !node.alive
        ? "var(--rs-surface-2)"
        : node.role === "leader"
          ? "var(--rs-amber-soft)"
          : node.role === "candidate"
            ? "var(--rs-primary-soft)"
            : "var(--rs-node-bg)";

      g.appendChild(
        svgEl("circle", {
          cx: p.x,
          cy: p.y,
          r: ringR,
          fill: "none",
          stroke: "var(--rs-border)",
          "stroke-width": 3.5,
        }),
      );

      if (node.alive) {
        g.appendChild(
          svgEl("circle", {
            cx: p.x,
            cy: p.y,
            r: ringR,
            fill: "none",
            stroke: strokeColor,
            "stroke-width": 3.5,
            "stroke-linecap": "round",
            "stroke-dasharray": node.role === "candidate" ? `5 4` : circ,
            "stroke-dashoffset":
              node.role === "candidate" ? 0 : circ * (1 - ratio),
            transform: `rotate(-90 ${p.x} ${p.y})`,
          }),
        );
      }

      g.appendChild(
        svgEl("circle", {
          class: "rs-node-circle",
          cx: p.x,
          cy: p.y,
          r: 33,
          fill: fillTint,
          stroke: strokeColor,
          "stroke-width": node.role === "leader" && node.alive ? 2.6 : 1.6,
        }),
      );

      const idTxt = svgEl("text", {
        x: p.x,
        y: p.y - 3,
        "text-anchor": "middle",
        "font-size": 14,
        "font-weight": 800,
        fill: node.alive ? "var(--rs-text)" : "var(--rs-text-subtle)",
      });
      idTxt.textContent = id;
      g.appendChild(idTxt);

      const roleLabel = !node.alive
        ? "Offline"
        : node.role === "leader"
          ? `Líder · T${node.currentTerm}`
          : node.role === "candidate"
            ? `${node.votesReceived.length}/${state.config.nodeCount} · T${node.currentTerm}`
            : `Seg. · T${node.currentTerm}`;

      const subTxt = svgEl("text", {
        x: p.x,
        y: p.y + 13,
        "text-anchor": "middle",
        "font-size": 9.8,
        "font-weight": 700,
        fill: !node.alive
          ? "var(--rs-red)"
          : node.role === "leader"
            ? "var(--rs-amber)"
            : node.role === "candidate"
              ? "var(--rs-primary)"
              : "var(--rs-text-subtle)",
      });
      subTxt.textContent = roleLabel;
      g.appendChild(subTxt);

      if (!node.alive) {
        g.appendChild(
          svgEl("line", {
            x1: p.x - 18,
            y1: p.y - 18,
            x2: p.x + 18,
            y2: p.y + 18,
            stroke: "var(--rs-red)",
            "stroke-width": 2.4,
            opacity: 0.75,
          }),
        );
        g.appendChild(
          svgEl("line", {
            x1: p.x + 18,
            y1: p.y - 18,
            x2: p.x - 18,
            y2: p.y + 18,
            stroke: "var(--rs-red)",
            "stroke-width": 2.4,
            opacity: 0.75,
          }),
        );
      }

      const ledger = evaluateLedger(node.log, node.commitIndex);
      const visibleEntries = node.log.slice(-4);
      const chipW = 36;
      const chipGap = 4;
      const totalW = visibleEntries.length
        ? visibleEntries.length * chipW + (visibleEntries.length - 1) * chipGap
        : 0;
      const startX = p.x - totalW / 2;
      const chipY = p.y + 46;

      visibleEntries.forEach((entry, idx) => {
        const committed = entry.index <= node.commitIndex;
        const cx = startX + idx * (chipW + chipGap);
        g.appendChild(
          svgEl("rect", {
            x: cx,
            y: chipY,
            width: chipW,
            height: 17,
            rx: 4,
            fill: committed ? "var(--rs-emerald-soft)" : "var(--rs-amber-soft)",
            stroke: committed ? "var(--rs-emerald)" : "var(--rs-amber)",
            "stroke-width": 1.3,
            "stroke-dasharray": committed ? "none" : "3 2",
          }),
        );
        const ct = svgEl("text", {
          x: cx + chipW / 2,
          y: chipY + 11.5,
          "text-anchor": "middle",
          "font-size": 8.5,
          "font-weight": 700,
          fill: committed ? "var(--rs-emerald)" : "var(--rs-amber)",
        });
        ct.textContent = formatEntryChip(entry.command);
        g.appendChild(ct);
      });

      const isStale = node.alive && node.commitIndex < truth.commitIndex;
      const balText = `R$ ${ledger.balance}${ledger.draftCount > 0 ? "*" : ""}`;
      const balW = Math.max(54, balText.length * 6.5 + 14);
      const balY = visibleEntries.length ? chipY + 21 : p.y + 47;
      g.appendChild(
        svgEl("rect", {
          x: p.x - balW / 2,
          y: balY,
          width: balW,
          height: 18,
          rx: 9,
          fill: !node.alive
            ? "var(--rs-surface-2)"
            : isStale
              ? "var(--rs-amber-soft)"
              : "var(--rs-emerald-soft)",
          stroke: !node.alive
            ? "var(--rs-border-strong)"
            : isStale
              ? "var(--rs-amber)"
              : "var(--rs-emerald-border)",
          "stroke-width": 1.2,
        }),
      );
      const bt = svgEl("text", {
        x: p.x,
        y: balY + 12.2,
        "text-anchor": "middle",
        "font-size": 9.8,
        "font-weight": 700,
        fill: !node.alive
          ? "var(--rs-text-subtle)"
          : isStale
            ? "var(--rs-amber)"
            : "var(--rs-emerald)",
      });
      bt.textContent = balText;
      g.appendChild(bt);

      svg.appendChild(g);
    });
  }

  function resolveInitialPreset(root) {
    const attrPreset = root.dataset.preset;
    const allowUrl =
      root.dataset.urlPreset === "true" ||
      document.querySelectorAll("[data-raft-simulator]").length === 1;
    if (allowUrl) {
      try {
        const qp = new URLSearchParams(window.location.search).get("preset");
        if (qp && VALID_PRESETS.indexOf(qp) !== -1) return qp;
      } catch (e) {}
    }
    if (attrPreset && VALID_PRESETS.indexOf(attrPreset) !== -1)
      return attrPreset;
    return "partition_2_3";
  }

  function mountRaftSimulator(root) {
    if (!root || root.dataset.raftMounted === "1") return;
    root.dataset.raftMounted = "1";

    let activePreset = resolveInitialPreset(root);
    let splitVoteEnabled = activePreset === "split_vote";
    let timeline = createTimeline(createInitialState(activePreset));
    let timerId = null;
    let speed = 1;
    let openPopover = null;
    let readMode = "local";

    root.innerHTML = `
      <div class="raft-sim-topbar">
        <div class="raft-sim-tabs">
          <button type="button" class="raft-sim-tab" data-tab="election_happy_path">1. Eleição</button>
          <button type="button" class="raft-sim-tab" data-tab="replication">2. Replicação</button>
          <button type="button" class="raft-sim-tab" data-tab="partition_2_3">3. Partição 2|3</button>
          <button type="button" class="raft-sim-tab" data-tab="heal">4. Cura</button>
          <button type="button" class="raft-sim-toggle" data-split-toggle hidden>Split Vote</button>
        </div>
        <div class="raft-sim-badges">
          <span class="raft-sim-badge is-quorum" data-quorum-badge>Quórum: 3/5</span>
          <span class="raft-sim-badge is-ok" data-inv-badge>Invariante: OK</span>
        </div>
      </div>

      <div class="raft-sim-body">
        <div class="raft-sim-canvas-wrap">
          <svg class="raft-sim-svg" viewBox="0 0 760 468" role="img" aria-label="Simulador de consenso Raft com 5 balcões do Pix"></svg>
          <div class="raft-sim-hint">Clique em um balcão para derrubar / religar · * indica rascunho não confirmado</div>
        </div>

        <aside class="raft-sim-sidebar">
          <div class="raft-sim-side-block">
            <h4 class="raft-sim-side-title"><span>Extrato / Respostas</span></h4>
            <div class="raft-sim-results" data-results></div>
          </div>
          <div class="raft-sim-side-block is-grow">
            <h4 class="raft-sim-side-title"><span>Eventos</span></h4>
            <div class="raft-sim-list" data-events></div>
          </div>
          <div class="raft-sim-side-block">
            <h4 class="raft-sim-side-title"><span>Legenda</span></h4>
            <div class="raft-sim-legend">
              <span class="raft-sim-legend-item"><i class="rs-swatch-solid"></i>Commit</span>
              <span class="raft-sim-legend-item"><i class="rs-swatch-draft"></i>Rascunho</span>
              <span class="raft-sim-legend-item"><i class="rs-swatch-ring"></i>Timeout</span>
            </div>
          </div>
        </aside>
      </div>

      <div class="raft-sim-footer">
        <div class="raft-sim-controls">
          <button type="button" class="raft-sim-btn" data-rewind>← -1 tick</button>
          <button type="button" class="raft-sim-btn is-primary" data-play>▶ Play</button>
          <button type="button" class="raft-sim-btn" data-step>+1 tick →</button>
          <button type="button" class="raft-sim-btn" data-reset title="Reiniciar cenário">↺</button>
          <span class="raft-sim-tick" data-tick>Tick 0</span>
          <select class="raft-sim-select" data-speed aria-label="Velocidade">
            <option value="0.5">0.5x</option>
            <option value="1" selected>1x</option>
            <option value="2">2x</option>
          </select>
        </div>

        <div class="raft-sim-actions">
          <button type="button" class="raft-sim-btn is-emerald" data-open-pop="dep">Depositar</button>
          <button type="button" class="raft-sim-btn is-amber" data-open-pop="saq">Sacar</button>
          <button type="button" class="raft-sim-btn" data-open-pop="read">Ver extrato</button>
          <button type="button" class="raft-sim-btn is-danger" data-net-toggle>Cortar rede</button>
        </div>

        <div class="raft-sim-popover" data-popover hidden></div>
      </div>
    `;

    const svg = root.querySelector(".raft-sim-svg");
    const splitToggle = root.querySelector("[data-split-toggle]");
    const quorumBadge = root.querySelector("[data-quorum-badge]");
    const invBadge = root.querySelector("[data-inv-badge]");
    const resultsEl = root.querySelector("[data-results]");
    const eventsEl = root.querySelector("[data-events]");
    const tickEl = root.querySelector("[data-tick]");
    const playBtn = root.querySelector("[data-play]");
    const rewindBtn = root.querySelector("[data-rewind]");
    const stepBtn = root.querySelector("[data-step]");
    const resetBtn = root.querySelector("[data-reset]");
    const speedSel = root.querySelector("[data-speed]");
    const netBtn = root.querySelector("[data-net-toggle]");
    const popover = root.querySelector("[data-popover]");

    function stopPlay() {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      playBtn.textContent = "▶ Play";
    }

    function startPlay() {
      stopPlay();
      playBtn.textContent = "❚❚ Pause";
      const intervalMs = Math.round(520 / speed);
      timerId = setInterval(() => {
        timeline.step();
        render();
      }, intervalMs);
    }

    function loadPreset(presetName) {
      stopPlay();
      closePopover();
      activePreset = presetName;
      if (presetName === "split_vote") splitVoteEnabled = true;
      else if (presetName !== "election_happy_path") splitVoteEnabled = false;
      timeline.reset(createInitialState(presetName));
      render();
    }

    function closePopover() {
      openPopover = null;
      popover.hidden = true;
    }

    function defaultWriteNode(state) {
      return findActiveLeaderHint(state, "N1") || "N1";
    }

    function showPopover(kind) {
      if (openPopover === kind && !popover.hidden) {
        closePopover();
        return;
      }
      openPopover = kind;
      const state = timeline.getState();

      if (kind === "dep" || kind === "saq") {
        const isDep = kind === "dep";
        const presets = isDep ? [50, 100, 200] : [30, 50, 80];
        const defaultVal = isDep
          ? 100
          : state.network.partitions.length > 1
            ? 80
            : 80;
        const targetDefault = defaultWriteNode(state);

        popover.innerHTML = `
          <div class="raft-sim-popover-head">
            <span>${isDep ? "Depositar (DEP)" : "Sacar (SAQ)"}</span>
            <button type="button" class="raft-sim-chip" data-pop-close>×</button>
          </div>
          <label class="raft-sim-field">
            Balcão de destino
            <select data-pop-node>
              ${NODE_IDS.map((id) => {
                const n = state.nodes[id];
                const tag = !n.alive
                  ? "offline"
                  : n.role === "leader"
                    ? `líder T${n.currentTerm}`
                    : `seg. T${n.currentTerm}`;
                return `<option value="${id}" ${id === targetDefault ? "selected" : ""}>${id} (${tag})</option>`;
              }).join("")}
            </select>
          </label>
          <div class="raft-sim-field">
            Valor (R$)
            <div class="raft-sim-chips">
              ${presets.map((v) => `<button type="button" class="raft-sim-chip" data-pop-val="${v}">${isDep ? "+" : "-"}${v}</button>`).join("")}
            </div>
            <input type="number" min="1" max="9999" value="${defaultVal}" data-pop-amount />
          </div>
          <button type="button" class="raft-sim-btn ${isDep ? "is-emerald" : "is-amber"}" data-pop-submit>
            Enviar ${isDep ? "depósito" : "saque"}
          </button>
        `;

        const amountInput = popover.querySelector("[data-pop-amount]");
        popover.querySelectorAll("[data-pop-val]").forEach((btn) => {
          btn.addEventListener("click", () => {
            amountInput.value = btn.dataset.popVal;
          });
        });
        popover
          .querySelector("[data-pop-submit]")
          .addEventListener("click", () => {
            const targetNodeId = popover.querySelector("[data-pop-node]").value;
            const amount = Math.max(
              1,
              parseInt(amountInput.value, 10) || defaultVal,
            );
            const command = isDep ? `DEP +${amount}` : `SAQ -${amount}`;
            timeline.dispatch({ type: "CLIENT_WRITE", targetNodeId, command });
            closePopover();
            render();
          });
      } else if (kind === "read") {
        const defaultTarget =
          state.network.partitions.length > 1 ? "N1" : defaultWriteNode(state);
        popover.innerHTML = `
          <div class="raft-sim-popover-head">
            <span>Ver extrato</span>
            <button type="button" class="raft-sim-chip" data-pop-close>×</button>
          </div>
          <label class="raft-sim-field">
            Consultar qual balcão?
            <select data-pop-node>
              ${NODE_IDS.map((id) => {
                const n = state.nodes[id];
                const tag = !n.alive
                  ? "offline"
                  : n.role === "leader"
                    ? `líder T${n.currentTerm}`
                    : `seg. T${n.currentTerm}`;
                return `<option value="${id}" ${id === defaultTarget ? "selected" : ""}>${id} (${tag})</option>`;
              }).join("")}
            </select>
          </label>
          <div class="raft-sim-field">
            Modo de leitura
            <div class="raft-sim-segmented">
              <button type="button" data-read-mode="local" class="${readMode === "local" ? "is-selected" : ""}">Local</button>
              <button type="button" data-read-mode="read_index" class="${readMode === "read_index" ? "is-selected" : ""}">ReadIndex</button>
            </div>
          </div>
          <button type="button" class="raft-sim-btn is-primary" data-pop-submit>Consultar saldo</button>
        `;
        popover.querySelectorAll("[data-read-mode]").forEach((btn) => {
          btn.addEventListener("click", () => {
            readMode = btn.dataset.readMode;
            popover.querySelectorAll("[data-read-mode]").forEach((b) => {
              b.classList.toggle(
                "is-selected",
                b.dataset.readMode === readMode,
              );
            });
          });
        });
        popover
          .querySelector("[data-pop-submit]")
          .addEventListener("click", () => {
            const targetNodeId = popover.querySelector("[data-pop-node]").value;
            timeline.dispatch({
              type: "CLIENT_READ",
              targetNodeId,
              mode: readMode,
            });
            closePopover();
            render();
          });
      }

      popover
        .querySelector("[data-pop-close]")
        .addEventListener("click", closePopover);
      popover.hidden = false;
    }

    function render() {
      const state = timeline.getState();
      const inv = checkInvariants(state);
      const isPartitioned = state.network.partitions.length > 1;

      root.querySelectorAll("[data-tab]").forEach((btn) => {
        const isCurrent =
          btn.dataset.tab === activePreset ||
          (activePreset === "split_vote" &&
            btn.dataset.tab === "election_happy_path");
        btn.classList.toggle("is-active", isCurrent);
      });

      const showSplit =
        activePreset === "election_happy_path" || activePreset === "split_vote";
      splitToggle.hidden = !showSplit;
      splitToggle.classList.toggle("is-on", splitVoteEnabled);
      splitToggle.textContent = splitVoteEnabled
        ? "Split Vote: ON"
        : "Split Vote: OFF";

      quorumBadge.textContent = `Quórum: ${state.config.quorum}/${state.config.nodeCount}`;
      invBadge.textContent = inv.ok ? "Invariante: OK" : "Invariante: FALHA";
      invBadge.classList.toggle("is-ok", inv.ok);
      invBadge.classList.toggle("is-fail", !inv.ok);
      invBadge.title = inv.violations.join(" · ");

      tickEl.textContent = `Tick ${state.tick}`;
      rewindBtn.disabled = !timeline.canRewind();

      netBtn.textContent = isPartitioned ? "Curar rede" : "Cortar rede";
      netBtn.classList.toggle("is-emerald", isPartitioned);
      netBtn.classList.toggle("is-danger", !isPartitioned);

      renderSvg(svg, state, (nodeId) => {
        const node = timeline.getState().nodes[nodeId];
        timeline.dispatch({
          type: node.alive ? "KILL_NODE" : "RESTART_NODE",
          nodeId,
        });
        render();
      });

      if (!state.clientResults.length) {
        resultsEl.innerHTML = `<div class="raft-sim-empty">Use Depositar, Sacar ou Ver extrato para testar o balcão.</div>`;
      } else {
        resultsEl.innerHTML = state.clientResults
          .slice(0, 5)
          .map(
            (r) => `
          <div class="raft-sim-result is-${esc(r.status)}">
            <strong>${esc(r.title || r.command)}</strong>
            <span>${esc(r.message)}</span>
          </div>`,
          )
          .join("");
      }

      if (!state.events.length) {
        eventsEl.innerHTML = `<div class="raft-sim-empty">Sem eventos ainda.</div>`;
      } else {
        eventsEl.innerHTML = state.events
          .slice(0, 18)
          .map(
            (ev) => `
          <div class="raft-sim-event is-${esc(ev.kind)}">
            <span class="raft-sim-event-tick">t=${ev.tick}</span>
            <span>${esc(ev.text)}</span>
          </div>`,
          )
          .join("");
      }
    }

    root.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        if (tab === "election_happy_path") {
          loadPreset(splitVoteEnabled ? "split_vote" : "election_happy_path");
        } else {
          loadPreset(tab);
        }
      });
    });

    splitToggle.addEventListener("click", () => {
      splitVoteEnabled = !splitVoteEnabled;
      loadPreset(splitVoteEnabled ? "split_vote" : "election_happy_path");
    });

    rewindBtn.addEventListener("click", () => {
      stopPlay();
      timeline.rewind();
      render();
    });

    stepBtn.addEventListener("click", () => {
      stopPlay();
      timeline.step();
      render();
    });

    playBtn.addEventListener("click", () => {
      if (timerId !== null) stopPlay();
      else startPlay();
    });

    resetBtn.addEventListener("click", () => {
      loadPreset(activePreset);
    });

    speedSel.addEventListener("change", () => {
      speed = parseFloat(speedSel.value) || 1;
      if (timerId !== null) startPlay();
    });

    netBtn.addEventListener("click", () => {
      const state = timeline.getState();
      if (state.network.partitions.length > 1) {
        timeline.dispatch({ type: "HEAL_PARTITION" });
      } else {
        timeline.dispatch({
          type: "SET_PARTITION",
          groups: [
            ["N1", "N2"],
            ["N3", "N4", "N5"],
          ],
        });
      }
      render();
    });

    root.querySelectorAll("[data-open-pop]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        showPopover(btn.dataset.openPop);
      });
    });

    const onOutsideClick = (e) => {
      if (
        !popover.hidden &&
        !popover.contains(e.target) &&
        !e.target.closest("[data-open-pop]")
      ) {
        closePopover();
      }
    };
    document.addEventListener("click", onOutsideClick);

    window.__raftSimCleanups = window.__raftSimCleanups || new Set();
    const cleanup = () => {
      stopPlay();
      document.removeEventListener("click", onOutsideClick);
      delete root.dataset.raftMounted;
    };
    window.__raftSimCleanups.add(cleanup);

    render();
  }

  function initAllRaftSimulators() {
    document
      .querySelectorAll("[data-raft-simulator]")
      .forEach(mountRaftSimulator);
  }

  window.RaftEngine = {
    createInitialState,
    dispatch,
    tick,
    checkInvariants,
    createTimeline,
    evaluateLedger,
  };
  window.mountRaftSimulator = mountRaftSimulator;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAllRaftSimulators);
  } else {
    initAllRaftSimulators();
  }

  if (!window.__raftSimLifecycleBound) {
    window.__raftSimLifecycleBound = true;
    document.addEventListener("astro:page-load", initAllRaftSimulators);
    document.addEventListener("astro:before-swap", () => {
      if (window.__raftSimCleanups) {
        window.__raftSimCleanups.forEach((fn) => fn());
        window.__raftSimCleanups.clear();
      }
    });
  }
})();
