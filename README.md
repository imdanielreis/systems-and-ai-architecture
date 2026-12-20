# Systems & AI Architecture

> 🇺🇸 English | 🇧🇷 [Leia em Português](./README.pt-BR.md)

Reference implementations, performance benchmarks, and Architecture Decision Records (ADRs) exploring high-throughput distributed systems and production AI engineering.

## Repository Structure

| Module                                                                    | Domain                            | Key Patterns & Focus                                                                                                  |
| :------------------------------------------------------------------------ | :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| [`/00-concurrency-and-locks`](./00-concurrency-and-locks)                 | Database Concurrency & Locks      | Lock Compatibility (`pg_locks`), Intent Locks, Pessimistic (`FOR UPDATE`), Optimistic (`version`), Atomic Updates, Write Skew, SERIALIZABLE (SSI), Deadlocks, Lock Ordering, Retry |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark) | Distributed Systems & Reliability | Distributed Rate Limiting (Redis + Lua), Idempotency, Concurrency Control, Latency Benchmarks (`p95`/`p99`)           |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc)     | Event-Driven & Observability      | Transactional Outbox, Kafka, Circuit Breakers, Dead Letter Queues, OpenTelemetry Tracing                              |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline)             | AI Data & Retrieval               | Hybrid Search (Vector + BM25), Cross-Encoder Reranking, Multi-Tenant Isolation, Retrieval Metrics (`Recall@K`, `MRR`) |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails)         | Agentic Systems & LLMOps          | Stateful Orchestration, Model Context Protocol (MCP), Automated Evals, Semantic Caching & FinOps                      |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs)               | Technical Strategy & Governance   | Architecture Decision Records (ADRs), System Design Trade-offs, Rollout & Migration Strategies                        |

## Interactive Playground

This repository includes a local web playground (`/playground`) that automatically discovers every lab with a `lab.manifest.js` file, lets you tweak parameters interactively, and visualizes execution timelines and live database lock snapshots (`pg_locks`).

For the four [concurrency labs](./00-concurrency-and-locks), use a PostgreSQL lab database with permission to create schemas. Each run uses its own schema. In a wait-for graph, an arrow points to the blocker. In the write skew example in lab 03, a read dependency points to the transaction that changed the data the reader saw.

### Prerequisites

- **Node.js:** LTS `jod` (see `.nvmrc`)
- **Docker & Docker Compose:** for PostgreSQL and MySQL containers

### Running the Playground

1. Start the database containers from the repository root:

   ```bash
   docker compose up -d
   ```

2. Install root dependencies and start the playground server:

   ```bash
   npm install
   npm run playground
   ```

3. Open [http://localhost:3000](http://localhost:3000) in your browser (override the port with `PLAYGROUND_PORT` if needed).

## Principles

- **Verifiability:** Every proof of concept includes containerized dependencies (`docker-compose`) and deterministic load/evaluation scripts.
- **Measured Trade-offs:** Architectural choices are backed by latency, throughput, and unit economics (FinOps) data rather than assumptions.
- **Production Readiness:** Emphasis on failure modes, observability, and security boundaries from day one.
