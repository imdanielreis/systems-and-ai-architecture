# Systems & AI Architecture

> 🇺🇸 English | 🇧🇷 [Leia em Português](./README.pt-BR.md)

Reference implementations, performance benchmarks, and Architecture Decision Records (ADRs) exploring high-throughput distributed systems and production AI engineering.

## Repository Structure

| Module                                                                    | Domain                            | Key Patterns & Focus                                                                                                  |
| :------------------------------------------------------------------------ | :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| [`/00-concurrency-and-locks`](./00-concurrency-and-locks/README.md)                 | Database Concurrency & Locks      | Lock Compatibility (`pg_locks`), Intent Locks, Pessimistic (`FOR UPDATE`), Optimistic (`version`), Atomic Updates, Write Skew, SERIALIZABLE (SSI), Deadlocks, Lock Ordering, Retry |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark/README.md) | Distributed Systems & Reliability | [Raft consensus](./01-distributed-systems-benchmark/raft/README.md), leader election, quorum, network partitions, ReadIndex, Distributed Rate Limiting (Redis + Lua), Idempotency, Concurrency Control, Latency Benchmarks (`p95`/`p99`)           |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc)     | Event-Driven & Observability      | Transactional Outbox, Kafka, Circuit Breakers, Dead Letter Queues, OpenTelemetry Tracing                              |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline)             | AI Data & Retrieval               | Hybrid Search (Vector + BM25), Cross-Encoder Reranking, Multi-Tenant Isolation, Retrieval Metrics (`Recall@K`, `MRR`) |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails)         | Agentic Systems & LLMOps          | Stateful Orchestration, Model Context Protocol (MCP), Automated Evals, Semantic Caching & FinOps                      |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs)               | Technical Strategy & Governance   | Architecture Decision Records (ADRs), System Design Trade-offs, Rollout & Migration Strategies                        |

## Interactive playground

Your account holds R$100. The network splits as two withdrawal requests arrive, one for R$80 and another for R$50. **Which one can the bank confirm?** In the Raft lab, you control five replicas, cut the network and follow each vote and ledger entry.

### Getting started

With Node.js and npm installed (see [`.nvmrc`](./.nvmrc)), run these commands from the repository root.

```bash
npm ci
npm run playground
```

Open the [local playground](http://localhost:3000/) or choose a lab below. Adjust the port in the links if you set `PLAYGROUND_PORT`. **Raft runs in the browser without Docker or PostgreSQL.**

| Lab guide | What to investigate | Local playground |
| --- | --- | --- |
| [Raft · Five bank counters and one balance](./01-distributed-systems-benchmark/raft/README.md) | Why does an isolated leader return R$100 locally but reject a `ReadIndex` request? | [Open Raft](http://localhost:3000/#raft) |
| [Lock compatibility](./00-concurrency-and-locks/01-lock-compatibility/README.md) | Why does one `INSERT` wait while another goes through? | [Open 01](http://localhost:3000/#01-lock-compatibility) |
| [Concurrent withdrawals](./00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.md) | How can two approved withdrawals reduce the balance only once? | [Open 02](http://localhost:3000/#02-pessimistic-vs-optimistic) |
| [Isolation and write skew](./00-concurrency-and-locks/03-isolation-and-write-skew/README.md) | How can two doctors leave a shift uncovered by updating different rows? | [Open 03](http://localhost:3000/#03-isolation-and-write-skew) |
| [Deadlocks](./00-concurrency-and-locks/04-deadlock/README.md) | What changes when both transfers lock accounts in the same order? | [Open 04](http://localhost:3000/#04-deadlock) |

### PostgreSQL labs

For the four concurrency labs, check `.env.development` and start PostgreSQL with Docker Compose in a second terminal at the repository root.

```bash
docker compose up -d --wait postgres
```

Use a test database with permission to create schemas. Each run uses its own schema. In a wait-for graph, an arrow points to the blocker. In the write skew example in lab 03, a read dependency points to the transaction that changed the data the reader saw.

The [playground](./playground/) discovers labs through their `lab.manifest.js` files. In PostgreSQL experiments, you can adjust parameters and compare the execution timeline with `pg_locks` snapshots.

## Principles

- **Verifiability:** Lab guides explain how to reproduce experiments and compare results with recorded evidence.
- **Measured Trade-offs:** Architectural choices are backed by latency, throughput, and unit economics (FinOps) data rather than assumptions.
- **Production Readiness:** Emphasis on failure modes, observability, and security boundaries from day one.
