# ADR-003: Ordenação de locks, validação antecipada e retry em transferências no PostgreSQL

- **Status:** Aceito
- **Data:** 2026-12-19
- **Laboratório:** [04-deadlock](../00-concurrency-and-locks/04-deadlock/README.pt-BR.md)

## Contexto

No [ADR-001](./ADR-001-concurrency-control-account-balances.md) protegemos o saldo de uma conta. No [ADR-002](./ADR-002-write-skew-and-isolation-levels.md) a regra passou a depender de várias linhas. Agora temos outro problema. O que acontece quando duas transações já seguram parte dos locks e cada uma precisa do que a outra pegou?

Alice transfere R$ 10 pro Bruno. Bruno transfere R$ 50 pra Alice. Se cada um começar pelo débito, as duas contas ficam travadas. Uma transação espera pela outra até o PostgreSQL intervir. Temos que proteger o dinheiro (_safety_) e permitir que os pedidos avancem (_liveness_). Dá pra preservar os R$ 300 do laboratório e ainda falhar em três dos cinco Pix.

## Decisão

Em `READ COMMITTED`, para transferências entre contas identificadas por IDs imutáveis:

1. **Travar as duas contas em ordem crescente**, independentemente da direção do Pix. Preferir uma consulta. Se forem necessárias duas, ordenar os IDs antes do primeiro lock.
2. **Validar cedo.** Rejeitar IDs inválidos, origem igual ao destino e valores que não sejam centavos inteiros positivos. Com os locks adquiridos, conferir as duas contas e o saldo da origem antes de alterar qualquer linha. Verificar o efeito de cada `UPDATE`. Zero linhas afetadas não gera erro por si só.
3. **Garantir o saldo no banco.** Usar `balance NUMERIC(12,2) NOT NULL` com `CONSTRAINT accounts_balance_non_negative CHECK (balance >= 0)`. Só classificar `23514` como recusa de saldo quando o nome da constraint corresponder. Um erro inesperado precisa aparecer como falha técnica.
4. **Recuperar deadlocks residuais.** Após `40P01`, encerrar a tentativa com `ROLLBACK` e repetir a transação inteira, incluindo a validação. No lab são até cinco retries, base de 50 ms, jitter aditivo de 0 a 39 ms e teto de 1 s. Recusas de negócio, `55P03` e outros erros não entram nesse retry.

```sql
SELECT id, (balance * 100)::bigint AS cents
FROM accounts
WHERE id = ANY($1::int[])
ORDER BY id
FOR UPDATE;
```

A mesma ordem precisa valer para jobs, lotes e outros caminhos de escrita. Se toda nova aquisição de uma conta segue uma ordem estritamente crescente, um ciclo por inversão desses IDs exigiria algo como `1 < 2 < 3 < 1`. Das condições de Coffman (exclusão mútua, posse e espera, ausência de preempção e espera circular), atacamos a espera circular. Outros recursos e conversões de modos de lock ainda podem formar ciclos.

### O que precisa continuar valendo

- Cada saldo final confere com o inicial mais os créditos confirmados menos os débitos confirmados daquela conta. Uma transferência invertida pode preservar a soma e ainda estar errada.
- A soma do lote fechado permanece igual à inicial e nenhuma conta fica negativa. Nos casos com três contas são R$ 300.
- Aguardar todas as sessões antes de reconciliar, inclusive quando uma delas falha. Separar tentativa abortada, pedido confirmado, recusa de negócio e falha técnica.

### Tempo de espera

| Configuração        | Para que serve                        | No lab                |
| ------------------- | ------------------------------------- | --------------------- |
| `deadlock_timeout`  | Quando investigar uma espera por lock | 1 s no servidor usado |
| `lock_timeout`      | Limite por aquisição de lock          | 0, exceto 6A e 6B     |
| `statement_timeout` | Limite por instrução                  | 10 s na nova suíte    |

O primeiro relógio começa com a espera daquela sessão. O ciclo pode ter se formado depois. Em produção, limitar esperas e tentativas dentro do prazo do pedido. Usar um `lock_timeout` curto pode fazer aparecer `55P03` antes do `40P01`.

## Evidências

### Primeira execução, antes da refatoração

[Log original](../00-concurrency-and-locks/04-deadlock/deadlock-evidence.log) de 19/12/2026, 22:28 UTC. PostgreSQL 16.0, Node.js 22.24.0, três contas de R$ 100, pausa de 100 ms e monitor a cada 100 ms. A primeira família só registrava tempo de parede. Nos outros casos, `totalTimeMs` mede o lote de workers. A coluna de resultados segue a ordem commits, saldo insuficiente, retries esgotados e violações do CHECK.

| Cenário | Estratégia                                       | Ordenação         | Retries (`max`) | Tempo do lote (`totalTimeMs`) |  Parede |       Deadlocks (`40P01`) | Amostras com ciclo | Commit / Insuf. / Exaust. / CHECK | Saldos finais (1 / 2 / 3)     | Soma preservada |
| ------- | ------------------------------------------------ | ----------------- | --------------: | ----------------------------: | ------: | ------------------------: | -----------------: | --------------------------------- | ----------------------------- | --------------- |
| **1A**  | 2× `UPDATE` direto                               | `false`           |               5 |                             — | 1303 ms | 1 (re-tentativa em 53 ms) |                  1 | Todas ok após retry               | `140.00` / `60.00` / `100.00` | `true`          |
| **1B**  | 2× `UPDATE` direto                               | `true`            |               5 |                             — |  253 ms |                         0 |                  0 | Todas ok                          | `140.00` / `60.00` / `100.00` | `true`          |
| **1C**  | 2× `UPDATE` direto                               | `false`           |               0 |                             — | 1145 ms |   ≥ 1 (`40P01` propagado) |                  1 | Falha não recuperada              | —                             | —               |
| **2A**  | 5× `UPDATE` condicional                          | `false`           |               5 |                       1276 ms | 1336 ms |            2 (retries: 2) |                  2 | 4 / 1 / 0 / 0                     | `170.00` / `40.00` / `90.00`  | `true`          |
| **2B**  | 5× `UPDATE` condicional                          | `true`            |               5 |                        417 ms |  464 ms |                         0 |                  0 | 5 / 0 / 0 / 0                     | `80.00` / `40.00` / `180.00`  | `true`          |
| **2C**  | 5× `UPDATE` condicional                          | `false`           |               0 |                       1109 ms | 1145 ms |            3 (retries: 0) |                  2 | 1 / 1 / 3 / 0                     | `40.00` / `160.00` / `100.00` | `true`          |
| **3A**  | 5× (2× `SELECT FOR UPDATE`)                      | `false`           |               5 |                       1324 ms | 1364 ms |            2 (retries: 2) |                  2 | 4 / 1 / 0 / 0                     | `80.00` / `110.00` / `110.00` | `true`          |
| **3B**  | 5× (2× `SELECT FOR UPDATE`)                      | `true`            |               5 |                        425 ms |  470 ms |                         0 |                  0 | 4 / 1 / 0 / 0                     | `30.00` / `90.00` / `180.00`  | `true`          |
| **4A**  | 5× (1× `ORDER BY id FOR UPDATE`) + check JS e DB | `SQL ORDER BY id` |               5 |                        533 ms |  584 ms |                         0 |                  0 | 5 / 0 / 0 / 0                     | `80.00` / `40.00` / `180.00`  | `true`          |
| **4B**  | 5× (1× `ORDER BY id FOR UPDATE`) + só `CHECK` DB | `SQL ORDER BY id` |               5 |                        533 ms |  592 ms |                         0 |                  0 | 5 / 0 / 0 / 0                     | `80.00` / `40.00` / `180.00`  | `true`          |

O ganho de 80,6% veio de **1A → 1B** naquela rodada. Os dois usaram `UPDATE` direto com até cinco retries. No [1A](../00-concurrency-and-locks/04-deadlock/models/scenarios.js), a barreira força as duas sessões a chegar ao primeiro lock antes de prosseguir. No 1B a ordenação leva ambas à mesma conta primeiro, por isso desligamos a barreira. A [consulta única](../00-concurrency-and-locks/04-deadlock/models/single.js) entra na série 4. No 1A houve ainda espera pela detecção, rollback, 53 ms de backoff programado e nova tentativa. Não dá pra atribuir toda a diferença a um cronômetro de 1 s ou às quatro camadas juntas.

O título do 2C no log original diz `UPDATE direto`. A tabela usa a nomenclatura da [implementação atual](../00-concurrency-and-locks/04-deadlock/models/conditional.js), que confere o saldo no `WHERE`. Mantivemos o registro histórico da execução.

No 2A, aos 114 ms, os cinco PIDs estavam no anel observado. Não receber `40P01` não prova que a sessão estava fora do ciclo. No 2C vimos três abortos e duas amostras distintas com ciclo. O polling pode perder transições ou registrar o mesmo ciclo em grafos diferentes. No 4B os cinco pedidos passaram. Por isso incluímos uma prova de saldo insuficiente com entrada fixa.

### Benchmark repetido

[JSON completo](../00-concurrency-and-locks/04-deadlock/docs/benchmark.json). PostgreSQL 16.0 local em ARM64, Node.js 26.8.1, conexões aquecidas, primeira rodada descartada, ordem das estratégias alternada e monitor desligado. São 30 lotes de 5 Pix por variante, com até 5 retries e 100 ms de processamento simulado. O `CHECK` está presente em todas as variantes. Em cada lote voltamos a R$ 100 por conta.

| Estratégia                               |      p50 |      p95 |      p99 | Aborts 40P01 | Commits / recusas | Commits/s |
| ---------------------------------------- | -------: | -------: | -------: | -----------: | ----------------: | --------: |
| UPDATE condicional, origem primeiro      | 1.115 ms | 1.323 ms | 3.320 ms |           69 |          124 / 26 |      2,97 |
| UPDATE condicional, ordenado             |   210 ms |   422 ms |   424 ms |            0 |          119 / 31 |     10,55 |
| Dois SELECT FOR UPDATE, origem primeiro  | 1.323 ms | 4.298 ms | 4.520 ms |          102 |          126 / 24 |      1,86 |
| Dois SELECT FOR UPDATE, ordenados        |   215 ms |   428 ms |   431 ms |            0 |          125 / 25 |      9,78 |
| Uma consulta ordenada, validação e CHECK |   216 ms |   530 ms |   532 ms |            0 |          131 / 19 |      9,43 |

Cada percentil usa os 150 pedidos daquela variante, incluindo as recusas e a espera pelos retries. Os 171 abortos foram de **tentativas**. Nenhum pedido terminou com falha técnica e os 150 lotes reconciliaram. O p99 aqui depende dos dois maiores tempos de cada amostra. As medições são locais, com outras atividades na máquina, e não estabelecem um SLA.

Prefira comparar cada estratégia consigo mesma, variando a ordem. No `UPDATE` condicional e nos dois `SELECT` a pausa fica entre aquisições. Na consulta única ocorre depois dos dois locks e da validação. Também muda quem consegue saldo. O menor p95 sozinho não decide qual estratégia adotar.

### Provas adicionais da nova suíte

[Resumo dos 18 cenários e amostras do 5A](../00-concurrency-and-locks/04-deadlock/docs/scenarios.log). Tempos de uma execução, separados dos percentis do benchmark.

| Caso    | Observação em uma execução                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4C / 4D | R$ 150 contra R$ 100. Só o CHECK devolveu `23514` em 104 ms. A validação antecipada recusou em 2 ms. Nenhum retry.                                                        |
| 5A      | Depois de observado o ciclo entre duas sessões, a terceira pediu só a conta 1. Aos 205 ms estava fora do anel e bloqueada. Sua operação levou 999 ms sem receber `40P01`. |
| 5B      | Dois pares independentes em quatro contas completaram juntos em 106 ms.                                                                                                   |
| 6A / 6B | Com 300 ms de limite houve `55P03`. Com 4.000 ms o detector chegou primeiro e vimos `40P01`.                                                                              |
| 7A / 7B | Oito Pix em 16 contas. Um destino comum levou 833 ms, oito pares independentes levaram 108 ms.                                                                            |

No teste de três contas, quaisquer dois pares compartilham pelo menos uma conta. Cinco operações confirmadas, cada uma com 100 ms segurando o par inteiro, já consomem pelo menos 500 ms nessa parte do fluxo. O 4A original levou 533 ms. Uma única consulta para obter os locks simplifica o protocolo, mas continua existindo fila.

### Quem faz parte do ciclo no 5A?

```mermaid
flowchart LR
  Karla -->|espera| Bruno
  Bruno -->|espera| Alice
  Alice -->|espera| Bruno
  linkStyle 0 stroke:#58a6ff,stroke-width:2px
  linkStyle 1,2 stroke:#f85149,stroke-width:2px
```

Seguindo as setas contínuas, dá pra sair do Bruno e voltar pra ele passando pela Alice. Nenhum caminho volta pra Karla. Ela sofreu o atraso sem participar do ciclo. A amostra dos 205 ms está no [log do 5A](../00-concurrency-and-locks/04-deadlock/docs/scenarios.log). O print do artigo veio de outra rodada, aos 209 ms.

| Pergunta | [Plantão do ADR-002](./ADR-002-write-skew-and-isolation-levels.md) | Pix do 5A |
| --- | --- | --- |
| O que a seta representa? | Tracejada, do leitor pra quem alterou a linha | Contínua, da sessão em espera pra quem a bloqueia |
| O que está em risco? | O mínimo de médicos no turno | O progresso dos dois Pix |
| O que observamos? | Em `REPEATABLE READ` ambos saíram. Em `SERIALIZABLE` houve `40001` | O detector abortou uma das transferências com `40P01` |
| Como tratamos? | Reavaliar a regra em uma transação serializável ou travar o conjunto certo | Adquirir locks em ordem comum e repetir a transação abortada dentro do limite |

## Alternativas e limites

- **Só retry:** paga pela detecção e pelo trabalho repetido. **Só ordenação:** não recupera uma vítima de um ciclo envolvendo outros recursos.
- **UPDATE condicional:** útil para débitos simples. Ao ordenar por ID pode creditar primeiro a conta menor e só depois descobrir que faltou saldo. O rollback precisa desfazer a primeira perna.
- **Só CHECK:** impede saldo negativo, mas pode descobrir o problema depois do trabalho simulado. Manter a transação curta e evitar chamadas externas segurando locks.
- **Commit de resultado desconhecido:** uma queda de rede durante o commit é diferente de um aborto confirmado por `40P01`. Antes de reenviar um Pix, consultar uma chave de idempotência única persistida com a transferência. Para eventos, gravar o registro de Outbox na mesma transação, publicar depois e deduplicar no consumidor. O laboratório não implementa pagamentos externos.
- **Monitor:** `pg_blocking_pids` pode incluir quem já detém o lock e quem está à frente na fila. O grafo mostra uma amostra e um caminho de ciclo. O contador de abortos vem do SQLSTATE. Em produção acompanhar também logs de espera, retries, latência e falhas por pedido.

## Como conferir

Na pasta do lab, rode `npm test`, `npm run dev -- 4C 4D 5A 5B 6A 6B 7A 7B` e `npm run --silent benchmark -- 30 5 3 100 5 0`. O [README](../00-concurrency-and-locks/04-deadlock/README.pt-BR.md) descreve o playground e os argumentos.

Referências do PostgreSQL 16: [deadlocks](https://www.postgresql.org/docs/16/explicit-locking.html#LOCKING-DEADLOCKS), [deadlock_timeout](https://www.postgresql.org/docs/16/runtime-config-locks.html), [pg_locks](https://www.postgresql.org/docs/16/view-pg-locks.html) e [pg_blocking_pids](https://www.postgresql.org/docs/16/functions-info.html).
