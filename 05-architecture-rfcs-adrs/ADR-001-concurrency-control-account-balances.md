# ADR-001: Estratégia de Controle de Concorrência em Saldos Transacionais

- **Status:** Aceito
- **Data:** 2026-12-15
- **Módulos Relacionados:**
  - [`00-concurrency-and-locks/01-lock-compatibility`](../00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md)
  - [`00-concurrency-and-locks/02-pessimistic-vs-optimistic`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md)

## Contexto

Operações concorrentes de débito sobre uma mesma conta no PostgreSQL estão sujeitas a condições de corrida (*Lost Update*) quando executadas com leitura seguida de escrita sem controle de concorrência (`SELECT` -> validação em aplicação -> `UPDATE`).

Nos experimentos do módulo `00-concurrency-and-locks`, observamos três fatores críticos que mudam o comportamento do banco:

1. **Contenção em *Hot Row*:** múltiplas transações disputando simultaneamente a mesma linha entram em fila no *lock manager* do PostgreSQL (`ShareLock` em `transactionid`/`tuple`, evidenciado no lab `01-lock-compatibility`).
2. ***Think Time* entre Leitura e Escrita:** qualquer latência de aplicação ou chamada externa dentro de uma transação aberta mantém locks de linha e conexões do pool ocupados por todo esse intervalo.
3. **Tempestade de Retries vs. Serialização:** estratégias otimistas evitam bloqueios no banco, mas degradam rapidamente sob alta contenção devido a falhas de *compare-and-swap* e reexecuções repetidas.

Precisamos de uma diretriz padrão para escolher entre **Lock Pessimista**, **Lock Otimista** e **Update Atômico** nos serviços que manipulam saldo ou estoque.

## Decisão

Adotamos uma **matriz de seleção por perfil de fluxo**, banindo o padrão leitura-escrita sem lock em qualquer operação crítica:

1. **Padrão Principal — *Atomic Update* (`UPDATE ... WHERE balance >= $1`):**
   Usar como primeira escolha sempre que a regra de negócio puder ser expressa em uma única instrução SQL condicional sobre uma única linha, sem chamadas externas ou validações multi-entidade entre a leitura e a escrita.
2. **Alta Contenção ou Múltiplas Invariantes — Lock Pessimista (`SELECT ... FOR UPDATE`) com `lock_timeout`:**
   Usar quando a transação precisar ler e validar múltiplas tabelas/regras antes de atualizar, ou quando houver alta contenção (*hot row*) onde retries otimistas causariam desperdício de CPU e degradação de `p99`.
   - **Guardrail obrigatório:** definir `SET LOCAL lock_timeout` para garantir *fail-fast* e proteger o pool de conexões contra enfileiramento indefinido.
3. **Baixa Contenção ou *Think Time* Longo — Lock Otimista (coluna `version` + retry limitado):**
   Usar quando a taxa de conflito na mesma chave for baixa ou quando houver etapas intermediárias antes da gravação em que manter uma transação de banco aberta seria inviável.
   - **Guardrail obrigatório:** limitar `maxRetries` (com *backoff* quando aplicável) para evitar *livelock* caso o perfil de tráfego mude para *hot row*.

## Alternativas Consideradas e Trade-offs

| Estratégia | Mecanismo no PostgreSQL | Vantagens | Desvantagens / Riscos |
| :--- | :--- | :--- | :--- |
| **Sem Lock** | `SELECT` + `UPDATE` simples | Zero bloqueio explícito | **Inviável:** permite *Lost Update* e saldo inconsistente |
| **Update Atômico** | `UPDATE ... WHERE id = $1 AND balance >= $2` | Menor duração de lock (apenas na escrita), sem retries na aplicação, menor *round-trip* | Limitado a regras expressáveis em uma única instrução SQL |
| **Lock Pessimista** | `SELECT ... FOR UPDATE` | Garante serialização sem retries; suporta regras complexas na transação | Mantém lock e conexão do pool presos durante todo o *think time*; risco de saturação em *hot row* |
| **Lock Otimista** | Coluna `version` + `WHERE version = $3` | Não segura lock nem conexão entre leitura e escrita | Sob alta contenção, gera tempestade de retries, aumento de `p99` e possíveis falhas por `maxRetries` |

## Consequências

- **Positivas:**
  - Eliminação de *Lost Updates* por padrão arquitetural.
  - Redução de contenção no pool de conexões ao priorizar *Atomic Update* para débitos simples.
  - Proteção contra travamento em cascata via `lock_timeout` nos fluxos pessimistas.
- **Negativas / Custos Aceitos:**
  - Serviços com Lock Otimista precisam tratar explicitamente falhas após `maxRetries`.
  - Fluxos com Lock Pessimista exigem monitoramento de `pg_locks` e tempo de espera em fila caso o *think time* cresça.

## Verificação

Os comportamentos e cenários comparativos (baixa contenção, *hot row* e contenção moderada com *think time*) são reproduzíveis de forma determinística no experimento `00-concurrency-and-locks/02-pessimistic-vs-optimistic` via CLI (`npm run benchmark`) e no Playground interativo (`npm run playground`).
