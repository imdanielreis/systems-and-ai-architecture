# Systems & AI Architecture

> 🇺🇸 English | 🇧🇷 [Leia em Português](./README.pt-BR.md)

Reference implementations, performance benchmarks, and Architecture Decision Records (ADRs) exploring high-throughput distributed systems and production AI engineering.

## Repository Structure

| Module | Domain | Key Patterns & Focus |
| :--- | :--- | :--- |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark) | Distributed Systems & Reliability | Distributed Rate Limiting (Redis + Lua), Idempotency, Concurrency Control, Latency Benchmarks (`p95`/`p99`) |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc) | Event-Driven & Observability | Transactional Outbox, Kafka, Circuit Breakers, Dead Letter Queues, OpenTelemetry Tracing |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline) | AI Data & Retrieval | Hybrid Search (Vector + BM25), Cross-Encoder Reranking, Multi-Tenant Isolation, Retrieval Metrics (`Recall@K`, `MRR`) |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails) | Agentic Systems & LLMOps | Stateful Orchestration, Model Context Protocol (MCP), Automated Evals, Semantic Caching & FinOps |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs) | Technical Strategy & Governance | Architecture Decision Records (ADRs), System Design Trade-offs, Rollout & Migration Strategies |

## Principles

* **Verifiability:** Every proof of concept includes containerized dependencies (`docker-compose`) and deterministic load/evaluation scripts.
* **Measured Trade-offs:** Architectural choices are backed by latency, throughput, and unit economics (FinOps) data rather than assumptions.
* **Production Readiness:** Emphasis on failure modes, observability, and security boundaries from day one.
