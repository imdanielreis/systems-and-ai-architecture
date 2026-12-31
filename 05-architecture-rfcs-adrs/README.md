# 05 - Architecture RFCs & ADRs

Decisões e propostas dos laboratórios de concorrência e sistemas distribuídos.

## Índice de ADRs

| ID                                                           | Título                                                                     | Status | Módulo Relacionado                                                                                     |
| :----------------------------------------------------------- | :------------------------------------------------------------------------- | :----- | :----------------------------------------------------------------------------------------------------- |
| [ADR-001](./ADR-001-concurrency-control-account-balances.md) | Estratégia de Controle de Concorrência em Saldos Transacionais             | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md) |
| [ADR-002](./ADR-002-write-skew-and-isolation-levels.md)      | Proteção contra Write Skew e Escolha de Níveis de Isolamento no PostgreSQL | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md)  |
| [ADR-003](./ADR-003-deadlocks-and-lock-ordering-in-postgresql.md) | Ordenação de locks, validação antecipada e retry em transferências no PostgreSQL | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/04-deadlock/README.pt-BR.md) |
| [ADR-004](./ADR-004-rate-limiting.md) | Precisão, memória e rajadas | Proposto | [Rate limiter](../01-distributed-systems-benchmark/rate-limiter/README.pt-BR.md) |
