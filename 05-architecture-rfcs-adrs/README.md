# 05 - Architecture RFCs & ADRs

Registro de decisões arquiteturais (_Architecture Decision Records_) e especificações técnicas do repositório.

## Índice de ADRs

| ID                                                           | Título                                                                     | Status | Módulo Relacionado                                                                                     |
| :----------------------------------------------------------- | :------------------------------------------------------------------------- | :----- | :----------------------------------------------------------------------------------------------------- |
| [ADR-001](./ADR-001-concurrency-control-account-balances.md) | Estratégia de Controle de Concorrência em Saldos Transacionais             | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md) |
| [ADR-002](./ADR-002-write-skew-and-isolation-levels.md)      | Proteção contra Write Skew e Escolha de Níveis de Isolamento no PostgreSQL | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md)  |
| [ADR-003](./ADR-003-deadlocks-and-lock-ordering-in-postgresql.md) | Ordenação de locks, validação antecipada e retry em transferências no PostgreSQL | Aceito | [`00-concurrency-and-locks`](../00-concurrency-and-locks/04-deadlock/README.pt-BR.md) |

Não há ADR para o laboratório 01. O ADR-001 registra o lab 02, o ADR-002 o lab 03 e o ADR-003 o lab 04.
