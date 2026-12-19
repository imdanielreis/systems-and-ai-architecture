# ADR-002: Proteção contra Write Skew e Escolha de Níveis de Isolamento no PostgreSQL

- **Status:** Aceito
- **Data:** 2026-12-19
- **Módulos Relacionados:**
  - [`00-concurrency-and-locks/01-lock-compatibility`](../00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md)
  - [`00-concurrency-and-locks/02-pessimistic-vs-optimistic`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md)
  - [`00-concurrency-and-locks/03-isolation-and-write-skew`](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md)

## Contexto

No [ADR-001](./ADR-001-concurrency-control-account-balances.md), o problema cabia em **uma única linha**: dois saques disputando o saldo da mesma conta. Aqui a regra cruza **várias linhas** ao mesmo tempo: *"um turno nunca pode ficar com menos de 1 médico de plantão"*.

No laboratório `03-isolation-and-write-skew`, o turno 1 começa com 2 médicos ativos (`Ana` e `Bruno`). Duas transações concorrentes (`conn1` e `conn2`) consultam o turno ao mesmo tempo, veem `2 > 1` e cada uma tenta tirar um médico **diferente** do plantão:

- Em `READ COMMITTED`, cada query vê o snapshot mais recente já commitado. Como `conn1` e `conn2` atualizam tuplas diferentes (`id = 1` e `id = 2`), não há conflito de escrita direta. Os dois `COMMIT`s passam e o turno termina com **0 médicos ativos**.
- Em `REPEATABLE READ` (Snapshot Isolation), as duas transações operam sobre o mesmo snapshot congelado. Mesmo assim, o PostgreSQL só aborta por conflito quando duas transações tentam escrever na **mesma linha**. Atualizações disjuntas continuam passando — **Snapshot Isolation não impede Write Skew**.
- Em `SERIALIZABLE` (SSI — *Serializable Snapshot Isolation*), o PostgreSQL mantém *predicate locks* (`SIReadLock`) sobre o que cada transação leu. Eles não bloqueiam leituras nem escritas durante a transação, mas permitem detectar o ciclo de dependência cruzada leitura→escrita na hora do `COMMIT`, abortando `conn2` com `SQLSTATE 40001`.
- Em `READ COMMITTED + SELECT ... FOR UPDATE`, travamos as linhas ativas em ordem determinística (`ORDER BY id`). A segunda transação espera na fila do banco até o `COMMIT` da primeira, reavalia a query com o estado atualizado (apenas 1 médico ativo) e recusa a saída pela própria regra de negócio — sem erro `40001`.

A pergunta que orientou esta decisão foi: **se `SERIALIZABLE` parece mais rápido porque não bloqueia na leitura, ele é mesmo a melhor escolha em produção?**

## Decisão

1. **Não confiar em `REPEATABLE READ` para invariantes entre múltiplas linhas.** Ele protege contra *non-repeatable read* e *lost update* na mesma tupla, mas deixa Write Skew passar silenciosamente.
2. **Para invariantes de escopo conhecido e alta contenção, preferir lock pessimista (`READ COMMITTED + SELECT ... FOR UPDATE`)** — ou travar a **entidade pai** (`SELECT ... FROM shifts WHERE id = $1 FOR UPDATE`) quando novas linhas podem entrar no conjunto (*phantoms*). Sempre ordenar as linhas travadas (`ORDER BY id`) para evitar deadlocks (`40P01`) e configurar timeout por transação.
3. **Para regras complexas que cruzam várias tabelas ou predicados dinâmicos (sem uma linha pai clara), usar `SERIALIZABLE` (SSI) com retry obrigatório na aplicação** para `SQLSTATE 40001`. Usar `SERIALIZABLE` sem retry não é aceitável em produção: a transação abortada precisa ser reexecutada do zero (com limite de tentativas, backoff exponencial + full jitter e sem efeitos colaterais externos antes do `COMMIT`).
4. **Padronizar `lock_timeout` parametrizado em todos os laboratórios** com `SELECT set_config('lock_timeout', $1, true)` (equivalente seguro ao `SET LOCAL`, evitando interpolação de strings em SQL). O mesmo contrato mínimo de inputs foi unificado nos 3 labs da pasta `00-concurrency-and-locks`: `strategy`, `workers`, `thinkTimeMs` e `lockTimeoutMs`.

### Matriz de Decisão

| Estratégia | Evita Write Skew? | Erro Esperado na Aplicação | Comportamento / Latência | Quando Usar |
| :--- | :---: | :--- | :--- | :--- |
| `READ COMMITTED` (sem lock) | Não | Nenhum | Mínima | Operações independentes sem invariante entre linhas |
| `REPEATABLE READ` (Snapshot Isolation) | Não | `40001` apenas em conflito na mesma linha | Baixa | Relatórios e leituras consistentes sem regra cruzada de escrita |
| `SERIALIZABLE` (SSI + retry) | **Sim** | `40001` (`serialization_failure`) — exige retry | Rápido em baixa contenção; cauda (`p95`) degrada sob disputa intensa | Regras complexas multi-tabela onde travar manualmente é frágil |
| `READ COMMITTED + SELECT ... FOR UPDATE` | **Sim** (linhas existentes) | `55P03` (`lock_timeout`) em espera excessiva | Fila ordenada no banco; sem trabalho descartado | Alta contenção sobre conjunto conhecido; evita loops de retry |
| Lock na entidade pai (`shifts WHERE id = $1 FOR UPDATE`) | **Sim** (inclui inserções novas / *phantoms*) | `55P03` (`lock_timeout`) | Serializa todo o turno | Melhor equilíbrio quando há uma linha pai natural (turno, agenda, conta) |

### O que precisa continuar valendo

- **Invariante preservada:** `activeCount >= minOnDuty` em 100% das execuções protegidas, independente do número de workers simultâneos.
- **Retry apenas onde faz sentido:** o helper `runWithRetry` só repete erros `SQLSTATE 40001`. Timeouts (`55P03`), violações de constraint e erros inesperados sobem imediatamente.
- **Ordenação determinística:** todo `SELECT ... FOR UPDATE` em conjunto deve usar `ORDER BY id` para eliminar inversão de ordem de aquisição de locks (`40P01`).
- **Observabilidade de SSI na `pg_locks`:** ao inspecionar `pg_locks` antes do `COMMIT` em `SERIALIZABLE`, o filtro de `locktype` precisa incluir `'page'` (`locktype IN ('relation', 'transactionid', 'tuple', 'page')`), porque o PostgreSQL pode promover `SIReadLock` de tupla para página ou relação.

## O que medimos

### 1. Cenário clássico (2 conexões)

- Em `READ COMMITTED` e `REPEATABLE READ`: `conn1` e `conn2` concluíram `COMMIT` em linhas distintas; o turno terminou com `0` médicos ativos (`hasAnomaly: true`).
- Em `SERIALIZABLE`: `SIReadLock` apareceu em `pg_locks` antes do `COMMIT`, `conn2` recebeu `40001` e, com retry automático, reabriu a transação, leu `1` médico ativo e recusou a saída pela regra (`refused_after_retry`).
- Em `READ COMMITTED + FOR UPDATE`: `conn2` apareceu em `pg_locks` bloqueada por `conn1` (`pg_blocking_pids`), esperou o `COMMIT`, reavaliou com `1` médico ativo e fez `ROLLBACK` limpo pela regra.

### 2. Benchmark de contenção (30 workers simultâneos)

No `runContentionBenchmark` com `workers = 30`, `minOnDuty = 1` e `thinkTimeMs = 0` (`holdMs = 0`):

| Estratégia | Latência P95 | Por que isso aconteceu |
| :--- | :---: | :--- |
| `READ COMMITTED + SELECT ... FOR UPDATE` | **56 ms** | Fila ordenada dentro do PostgreSQL. Cada worker executa **uma única vez**, lê o estado já commitado e libera o lock rapidamente. |
| `SERIALIZABLE` (SSI + retry `40001`) | **142 ms** (~2,5x maior) | Todos os 30 workers avançam em paralelo, acumulam `SIReadLock`, sofrem aborts `40001` no `COMMIT`, descartam trabalho e dormem no backoff com jitter antes de tentar de novo. |

**Lição prática:** a sensação inicial de que *"SERIALIZABLE é mais rápido"* só vale sob **baixa contenção**, onde quase não há aborts `40001`. Assim que a disputa concentra no mesmo conjunto quente, o custo de retry e backoff domina a cauda (`p95`).

## Limites e revisão da decisão

- O benchmark de 30 workers rodou com `thinkTimeMs = 0` (lock segurado por microssegundos). Se cada transação executar trabalho demorado ou I/O enquanto segura a linha, a fila do `FOR UPDATE` cresce rapidamente e pode atingir `lock_timeout` (`55P03`).
- `SELECT ... FOR UPDATE` sobre `professionals WHERE currently_on_duty = true` protege as linhas existentes, mas não impede que uma transação insira uma nova linha que mude o conjunto (*phantom*) se a regra depender de ausência de registros. Nesses casos, usar lock na tabela pai (`shifts`) ou `SERIALIZABLE`.
- Reavaliar esta decisão se: o `p95`/`p99` ultrapassar o SLA do serviço, a taxa de `40001` em `SERIALIZABLE` passar de ~5–10% das requisições, ou aparecerem deadlocks (`40P01`) e timeouts (`55P03`) frequentes.

## Como conferir

```bash
cd 00-concurrency-and-locks/03-isolation-and-write-skew
npm run dev
```

Ou pelo playground único na raiz do repositório (`npm run playground`), selecionando **`03 · Níveis de Isolamento e Write Skew`** e variando **Workers Simultâneos** (de 2 a 50), **Tempo de processamento simulado (ms)** (`thinkTimeMs`), **Timeout de lock (ms)** (`lockTimeoutMs`) e **Máximo de retries**.
