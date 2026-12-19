# ADR-002: Proteção contra Write Skew e Escolha de Níveis de Isolamento no PostgreSQL

- **Status:** Aceito
- **Data:** 2026-12-19
- **Módulo Relacionado:** [`00-concurrency-and-locks/03-isolation-and-write-skew`](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md)

## Contexto

Em regras de negócio que dependem de uma **invariante distribuída entre múltiplas linhas** (por exemplo: *"sempre deve haver pelo menos 1 médico de plantão no turno"*), locks otimistas simples por linha e o isolamento padrão (`READ COMMITTED`) não impedem a anomalia de **Write Skew**.

No laboratório `03-isolation-and-write-skew`, duas transações concorrentes (`conn1` e `conn2`) consultam o turno 1 (com 2 profissionais ativos: `Ana` e `Bruno`), verificam que `ativos > 1` e removem registros **distintos**:
- Em `READ COMMITTED` e `REPEATABLE READ`, como não há conflito de escrita na mesma tupla, ambos os `COMMIT`s passam e o turno termina com **0 médicos ativos**.
- Em `SERIALIZABLE` (SSI), o PostgreSQL mantém `SIReadLock` sobre o conjunto lido (observável em `pg_locks` antes do `COMMIT` incluindo `locktype = 'page'`) e aborta `conn2` com `SQLSTATE 40001`.
- Em `READ COMMITTED + SELECT ... FOR UPDATE`, o lock pessimista serializa o acesso às linhas ativas em ordem determinística (`ORDER BY id`), fazendo `conn2` reavaliar a condição após o `COMMIT` de `conn1` e recusar a saída pela regra.

## Matriz de Decisão

| Estratégia | Evita Write Skew? | Erro de Aplicação Esperado | Contenção / Latência | Quando Usar |
| :--- | :---: | :--- | :--- | :--- |
| `READ COMMITTED` (sem lock) | Não | Nenhum | Mínima | Leituras/escritas independentes sem invariante entre linhas |
| `REPEATABLE READ` (Snapshot Isolation) | Não | `40001` apenas em conflito na mesma linha | Baixa | Relatórios consistentes e snapshots de leitura onde não há Write Skew |
| `SERIALIZABLE` (SSI) | **Sim** | `40001` (`serialization_failure`) — exige retry | Baixa em baixa contenção; alta taxa de aborts sob disputa intensa | Regras complexas envolvendo múltiplas tabelas/linhas onde travar manualmente é difícil ou sujeito a erro |
| `READ COMMITTED + SELECT ... FOR UPDATE` | **Sim** (para linhas existentes) | `55P03` (`lock_timeout`) em espera excessiva | Bloqueio explícito no conjunto selecionado | Contenção moderada sobre linhas já existentes; evita lógica de retry de `40001` |
| Lock na entidade pai (`SELECT ... FROM shifts WHERE id = $1 FOR UPDATE`) | **Sim** (inclui inserções novas / phantoms) | `55P03` (`lock_timeout`) | Serializa todo o turno | Melhor equilíbrio quando existe uma linha pai natural (turno, agenda, conta) e alta contenção |

## Evidência Empírica (30 Workers Simultâneos)

No benchmark de contenção do Lab 03 (`runContentionBenchmark` com `workers = 30`, `minOnDuty = 1` e `holdMs = 0`):

| Estratégia | Latência P95 | Comportamento sob Alta Contenção |
| :--- | :---: | :--- |
| `READ COMMITTED + SELECT ... FOR UPDATE` | **56 ms** | Fila ordenada no banco; cada worker executa uma única vez e reavalia o estado atualizado sem descartar trabalho |
| `SERIALIZABLE` (SSI + retry `40001`) | **142 ms** (~2,5x maior) | Concorrência otimista seguida de aborts `40001`, trabalho descartado e backoff com jitter |

## Decisão

1. **Nunca confiar em `REPEATABLE READ` para evitar Write Skew** no PostgreSQL: Snapshot Isolation protege contra *non-repeatable read* e *lost update*, mas não contra atualizações disjuntas guiadas por uma leitura compartilhada.
2. **Usar lock pessimista (`FOR UPDATE`) na linha pai ou nas linhas alvo** (sempre com `ORDER BY id` e `SET LOCAL lock_timeout`) quando o escopo da invariante é bem delimitado e a aplicação prefere serialização explícita sem loops de retry.
3. **Usar `SERIALIZABLE` (SSI) + retry com backoff exponencial e jitter** para `SQLSTATE 40001` quando a regra cruza múltiplas tabelas/predicados dinâmicos ou quando não há uma linha pai natural para lockar.
4. **Monitorar `pg_locks` incluindo `'page'`** ao investigar conflitos SSI, pois predicate locks (`SIReadLock`) podem ser promovidos de `tuple` para `page` ou `relation`.

## Consequências

- **Positivas:** Matriz objetiva para escolher entre `FOR UPDATE` e `SERIALIZABLE` sem superdimensionar o isolamento global do banco.
- **Trade-offs:** `SERIALIZABLE` exige idempotência e retry na camada de aplicação; `FOR UPDATE` exige `lock_timeout` configurado e ordenação determinística de acesso para evitar deadlocks (`40P01`).
