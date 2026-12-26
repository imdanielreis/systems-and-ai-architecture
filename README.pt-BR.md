# Arquitetura de Sistemas & IA

> 🇺🇸 [Read in English](./README.md) | 🇧🇷 Português

Implementações de referência, benchmarks de performance e _Architecture Decision Records_ (ADRs) explorando sistemas distribuídos de alta vazão e engenharia de IA em produção.

## Estrutura do Repositório

| Módulo                                                                    | Domínio                                           | Padrões & Foco Técnico                                                                                                   |
| :------------------------------------------------------------------------ | :------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------- |
| [`/00-concurrency-and-locks`](./00-concurrency-and-locks/README.pt-BR.md)                 | Concorrência & Locks em Banco de Dados            | Compatibilidade de Locks (`pg_locks`), _Intent Locks_, Pessimista (`FOR UPDATE`), Otimista (`version`), _Atomic Updates_, Write Skew, SERIALIZABLE (SSI), Deadlocks, Lock Ordering, Retry |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark/README.pt-BR.md) | Sistemas Distribuídos & Confiabilidade            | [Consenso Raft](./01-distributed-systems-benchmark/raft/README.pt-BR.md), eleição de líder, quórum, partições de rede, ReadIndex, _Rate Limiting_ Distribuído (Redis + Lua), Idempotência, Controle de Concorrência, Benchmarks de Latência (`p95`/`p99`)  |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc)     | Arquitetura Orientada a Eventos & Observabilidade | _Transactional Outbox_, Kafka, _Circuit Breakers_, _Dead Letter Queues_, Tracing com OpenTelemetry                       |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline)             | Engenharia de Dados & IA (RAG)                    | Busca Híbrida (Vetorial + BM25), _Cross-Encoder Reranking_, Isolamento Multi-Tenant, Métricas (`Recall@K`, `MRR`)        |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails)         | Sistemas Agênticos & LLMOps                       | Orquestração com Estado, _Model Context Protocol_ (MCP), _Evals_ Automatizados, Cache Semântico & FinOps                 |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs)               | Estratégia Técnica & Governança                   | _Architecture Decision Records_ (ADRs), Análise de _Trade-offs_, Estratégias de Migração e Rollout                       |

## Playground interativo

Você tem R$ 100 na conta. A rede cai e chegam dois saques, um de R$ 80 e outro de R$ 50. **Qual deles o banco pode confirmar?** No laboratório de Raft, você controla cinco réplicas, corta a rede e acompanha cada voto e cada lançamento no extrato.

### Como rodar

Com Node.js e npm instalados (veja [`.nvmrc`](./.nvmrc)), rode na raiz do repositório.

```bash
npm ci
npm run playground
```

Abra o [playground local](http://localhost:3000/) ou escolha um laboratório abaixo. Se você definiu `PLAYGROUND_PORT`, ajuste a porta nos links. **Raft roda no navegador, sem Docker ou PostgreSQL.**

| Guia do laboratório | O que investigar | Playground local |
| --- | --- | --- |
| [Raft · Os cinco balcões do Pix](./01-distributed-systems-benchmark/raft/README.pt-BR.md) | Por que o líder isolado mostra R$ 100 em uma leitura local e recusa a leitura com `ReadIndex`? | [Abrir Raft](http://localhost:3000/#raft) |
| [Compatibilidade de locks](./00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md) | Por que um `INSERT` espera e o outro passa? | [Abrir 01](http://localhost:3000/#01-lock-compatibility) |
| [Saques concorrentes](./00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md) | Como dois saques aprovados podem descontar o saldo uma vez só? | [Abrir 02](http://localhost:3000/#02-pessimistic-vs-optimistic) |
| [Isolamento e write skew](./00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md) | Como dois médicos podem sair do plantão ao atualizar linhas diferentes? | [Abrir 03](http://localhost:3000/#03-isolation-and-write-skew) |
| [Deadlocks](./00-concurrency-and-locks/04-deadlock/README.pt-BR.md) | O que acontece quando os dois Pix travam as contas na mesma ordem? | [Abrir 04](http://localhost:3000/#04-deadlock) |

### Laboratórios com PostgreSQL

Para os quatro laboratórios de concorrência, confira o arquivo `.env.development` e suba o PostgreSQL em outro terminal na raiz do repositório.

```bash
docker compose up -d --wait postgres
```

Use um banco de testes com permissão para criar schemas. Cada execução usa um schema próprio. No grafo de espera, a seta aponta pra quem bloqueia. No exemplo de write skew do lab 03, a seta de leitura aponta pra quem alterou o dado lido.

O [playground](./playground/) descobre os laboratórios pelos arquivos `lab.manifest.js`. Nos experimentos com PostgreSQL, você pode ajustar parâmetros e comparar a linha do tempo com as amostras de `pg_locks`.

## Princípios

- **Verificabilidade:** Os roteiros permitem reproduzir os experimentos e comparar resultados com as evidências registradas.
- **Trade-offs Mensurados:** Decisões arquiteturais são embasadas em dados de latência, vazão e custos unitários (FinOps), nunca em suposições.
- **Prontidão para Produção:** Foco em modos de falha, observabilidade e fronteiras de segurança desde o primeiro dia.
