# Arquitetura de Sistemas & IA

> 🇺🇸 [Read in English](./README.md) | 🇧🇷 Português

Laboratórios, medições e _Architecture Decision Records_ (ADRs) para sistemas que não podem perder dinheiro nem mentir o saldo. A série de concorrência e o simulador de Raft estão prontos para rodar. As pastas seguintes estão esboçadas, não terminadas.

## Estrutura do Repositório

| Módulo | Status | Domínio | O que tem aqui |
| :----- | :----- | :------ | :------------- |
| [`/00-concurrency-and-locks`](./00-concurrency-and-locks/README.pt-BR.md) | Pronto | Concorrência & locks em banco | Compatibilidade de locks (`pg_locks`), `FOR UPDATE`, versão otimista, _atomic update_, write skew, SERIALIZABLE (SSI), deadlocks, ordem dos locks, retry |
| [`/01-distributed-systems-benchmark`](./01-distributed-systems-benchmark/README.pt-BR.md) | Pronto (Raft) · em construção (rate limiter) | Sistemas distribuídos | [Raft](./01-distributed-systems-benchmark/raft/README.pt-BR.md): eleição, quórum, partições, ReadIndex. [Rate limiter](./01-distributed-systems-benchmark/rate-limiter/): token bucket e sliding window em memória, com testes — ainda sem playground e sem Redis + Lua |
| [`/02-event-driven-resilience-poc`](./02-event-driven-resilience-poc) | Em construção | Eventos & observabilidade | Planejado: _transactional outbox_, Kafka, _circuit breakers_, DLQ, OpenTelemetry. Ainda sem laboratório |
| [`/03-production-rag-pipeline`](./03-production-rag-pipeline) | Em construção | Recuperação (RAG) | Planejado: busca híbrida, reranking, isolamento multi-tenant, `Recall@K` / `MRR`. Ainda sem laboratório |
| [`/04-agentic-llmops-guardrails`](./04-agentic-llmops-guardrails) | Em construção | Sistemas agênticos & LLMOps | Planejado: orquestração com estado, MCP, evals, cache semântico. Ainda sem laboratório |
| [`/05-architecture-rfcs-adrs`](./05-architecture-rfcs-adrs) | Pronto (série de locks) | Decisões | ADRs dos laboratórios de concorrência. Novos ADRs entram com cada módulo terminado |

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
- **Trade-offs mensurados:** Os laboratórios prontos embasam escolhas em latência, vazão, retries e invariantes — não em slogan.
- **Dizer o que existe:** Uma pasta nesta árvore não é um produto pronto. O status da tabela acima é a fonte da verdade.
