# Arquitetura de Sistemas & IA

> 🇺🇸 [Read in English](./README.md) | 🇧🇷 Português

Implementações de referência, benchmarks de performance e *Architecture Decision Records* (ADRs) explorando sistemas distribuídos de alta vazão e engenharia de IA em produção.

## Estrutura do Repositório

| Módulo | Domínio | Padrões & Foco Técnico |
| :--- | :--- | :--- |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark) | Sistemas Distribuídos & Confiabilidade | *Rate Limiting* Distribuído (Redis + Lua), Idempotência, Controle de Concorrência, Benchmarks de Latência (`p95`/`p99`) |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc) | Arquitetura Orientada a Eventos & Observabilidade | *Transactional Outbox*, Kafka, *Circuit Breakers*, *Dead Letter Queues*, Tracing com OpenTelemetry |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline) | Engenharia de Dados & IA (RAG) | Busca Híbrida (Vetorial + BM25), *Cross-Encoder Reranking*, Isolamento Multi-Tenant, Métricas (`Recall@K`, `MRR`) |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails) | Sistemas Agênticos & LLMOps | Orquestração com Estado, *Model Context Protocol* (MCP), *Evals* Automatizados, Cache Semântico & FinOps |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs) | Estratégia Técnica & Governança | *Architecture Decision Records* (ADRs), Análise de *Trade-offs*, Estratégias de Migração e Rollout |

## Princípios

* **Verificabilidade:** Cada prova de conceito inclui dependências conteinerizadas (`docker-compose`) e scripts determinísticos de carga ou avaliação.
* **Trade-offs Mensurados:** Decisões arquiteturais são embasadas em dados de latência, vazão e custos unitários (FinOps), nunca em suposições.
* **Prontidão para Produção:** Foco em modos de falha, observabilidade e fronteiras de segurança desde o primeiro dia.
