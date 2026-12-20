# ADR-001: Estratégia de Controle de Concorrência em Saldos Transacionais

- **Status:** Aceito
- **Data:** 2026-12-15
- **Módulos Relacionados:**
  - [`00-concurrency-and-locks/01-lock-compatibility`](../00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md)
  - [`00-concurrency-and-locks/02-pessimistic-vs-optimistic`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md)

## Contexto

Duas pessoas consultam o saldo de R$ 100 e cada uma pede um saque de R$ 50. Se as duas mandarem gravar R$ 50, o banco pode executar os dois comandos `UPDATE` em sequência e ainda assim perder um dos débitos. Na hora de escrever, a conta já veio pronta e o saldo usado no cálculo ficou velho.

A pergunta que orienta esta decisão é simples. **O que precisa acontecer entre conferir o saldo e alterá-lo?**

Aqui tratamos de débitos positivos em contas existentes no PostgreSQL, com isolamento `READ COMMITTED`. A mesma lógica vale para dar baixa em um único item de estoque. Os testes abaixo usam contas.

## Decisão

Para debitar uma conta, vamos começar pelo **update atômico**. Se a regra cabe no próprio comando, a disputa pela mesma conta é mais um motivo para manter a operação curta.

```sql
UPDATE accounts
   SET balance = balance - $1,
       version = version + 1
 WHERE id = $2
   AND balance >= $1
RETURNING balance, version
```

Voltando aos dois saques, o primeiro deixa R$ 50. Se o segundo precisou esperar, o PostgreSQL [confere a condição de novo](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-READ-COMMITTED) sobre a linha atualizada e desconta os outros R$ 50. Um terceiro saque afetaria zero linhas. Se a conta puder não existir, esse resultado sozinho não distingue conta ausente de saldo insuficiente.

### Quando mudar de estratégia?

| Situação                                                                                                            | Escolha                                                                              | Custo que aceitamos                                                                               |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| O débito depende só da própria linha                                                                                | `UPDATE` condicional, mesmo com alta contenção                                       | A escrita ainda pode esperar outra transação.                                                     |
| Precisamos conferir e alterar várias linhas conhecidas em uma transação curta                                       | Pessimista, com `SELECT ... FOR UPDATE` nas linhas envolvidas, sempre na mesma ordem | A conexão e os locks ficam ocupados até o fim da transação. Ainda pode haver timeout ou deadlock. |
| A aplicação precisa calcular antes de gravar, o cálculo pode ser repetido e a versão raramente muda nesse intervalo | Otimista, com `WHERE id = $2 AND version = $3`                                       | A escrita pode esperar. Se a versão mudou, precisamos reler e refazer a conta.                    |
| A regra depende de um conjunto que pode ganhar novas linhas durante a validação                                     | Avaliar uma restrição no banco ou `SERIALIZABLE` em uma decisão própria              | Travar só as linhas encontradas pode deixar a regra desprotegida.                                 |

O caso **Sem Lock** fica no laboratório para reproduzir o erro. O problema é sobrescrever o saldo com um cálculo antigo sem conferir se a linha mudou.

### O que precisa continuar valendo

- O saldo nunca fica negativo. Em cada conta, o saldo inicial menos a soma dos saques aprovados precisa bater com o saldo final.
- Cada débito aprovado incrementa a versão uma vez, inclusive quando usamos o pessimista. Se um caminho de escrita esquecer a etiqueta, quem tirou a foto antiga pode passar na conferência.
- Recusa por saldo insuficiente, timeout com rollback e conflito de versão sem sucesso deixam saldo e versão intactos. Precisamos distinguir esses motivos na resposta e nas métricas.

### Quanto tempo vamos esperar?

No pessimista, o laboratório usa `set_config('lock_timeout', '3000ms', true)` dentro da transação, equivalente a `SET LOCAL`. O valor volta ao anterior quando a transação termina. Os 3 segundos valem para [cada tentativa de adquirir um lock](https://www.postgresql.org/docs/16/runtime-config-client.html#GUC-LOCK-TIMEOUT). A espera por uma conexão do pool fica fora desse relógio. Ao receber `55P03` nesse fluxo, fazemos rollback e registramos o timeout.

No otimista, o laboratório permite a tentativa inicial e até 100 retries. Comparei a repetição imediata com uma espera sorteada entre 0 e 2 ms no primeiro conflito. A cada novo conflito, o teto dobra até 50 ms. Durante essa pausa nenhuma conexão fica reservada pelo worker.

Esses valores servem para o experimento. Em um serviço, o limite de tentativas e o tempo de espera precisam caber no prazo da requisição. Evitamos chamadas externas com a linha travada e só repetimos trabalho que seja seguro refazer.

## O que medimos

No [experimento do cofrinho](https://imdanielreis.dev/blog/lock-optimistic-pessimistic-no-lock-atomic-update/), 50 pessoas tentaram sacar R$ 50 de uma conta com R$ 1.000. A rodada local registrada nos prints aprovou 20 saques nas três estratégias protegidas. O otimista fez 790 retries. Sem conferir a versão nem travar a leitura, os 50 pedidos voltaram com sucesso e ainda sobraram R$ 900.

Para conferir a decisão, compare a janela entre leitura e escrita no [saque sem lock](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/models/no-lock.js), no [pessimista](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/models/pessimistic.js) e no [otimista](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/models/optimistic.js). No [atômico](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/models/atomic.js), a condição e o débito estão na mesma instrução. Os 790 retries pertencem àquela rodada. O que conferimos a cada execução é se o saldo e a versão correspondem aos saques aprovados.

No benchmark mudei a pergunta. **Se houver dinheiro para todo mundo, quantos pedidos cada estratégia consegue atender?**

Cada conta começou com R$ 1 milhão. Rodei o PostgreSQL 16.0 em Docker e o Node.js 26.12.1 localmente. Cada rodada usou um pool novo de 20 conexões, compartilhado pelas estratégias na ordem da tabela. A sequência de contas por worker é fixa, com semente 42. O escalonamento e o sorteio do backoff variam.

| Cenário                | Contas | Workers × pedidos | Saque | Pausa |
| ---------------------- | -----: | ----------------: | ----: | ----: |
| A · Baixa contenção    |  1.000 |           50 × 10 | R$ 10 |  0 ms |
| B · Mesma conta        |      1 |          100 × 20 | R$ 50 |  0 ms |
| C · Contenção moderada |     10 |           50 × 10 | R$ 10 | 25 ms |

Descartei uma rodada de aquecimento. Cada coluna mostra a mediana de cinco rodadas. Os percentis em ms são calculados por rodada e incluem a espera no pool, as novas tentativas e os pedidos que falharam. A vazão conta apenas débitos aprovados por segundo. Retries e falhas são contagens por rodada.

| Cenário | Estratégia           | Aprovados/s |    p50 |     p95 |     p99 | Retries | Falhas |
| ------- | -------------------- | ----------: | -----: | ------: | ------: | ------: | -----: |
| A       | Pessimista           |     3845,58 |  10,96 |   29,27 |   34,06 |       0 |      0 |
| A       | Otimista             |     8420,17 |   5,63 |     7,1 |   11,85 |      18 |      0 |
| A       | Otimista com backoff |     8228,41 |    5,5 |    6,95 |   12,54 |      19 |      0 |
| A       | Atomic Update        |    13569,73 |   3,48 |    4,51 |    4,98 |       0 |      0 |
| B       | Pessimista           |     1663,12 |  54,68 |   85,55 |  107,74 |       0 |      0 |
| B       | Otimista             |      162,68 | 377,64 | 1226,74 | 1270,56 |   84545 |    268 |
| B       | Otimista com backoff |      560,17 |  43,46 |  653,98 | 1103,81 |   14634 |      0 |
| B       | Atomic Update        |     3995,72 |  22,68 |   35,83 |   44,49 |       0 |      0 |
| C       | Pessimista           |      244,85 |  168,9 |  280,18 |  329,94 |       0 |      0 |
| C       | Otimista             |      255,82 |  82,72 |  426,17 |  721,98 |    1969 |      0 |
| C       | Otimista com backoff |      231,53 |  57,13 |  550,55 |  845,52 |    1453 |      0 |
| C       | Atomic Update        |      1741,8 |  27,43 |   36,29 |   40,72 |       0 |      0 |

[Resultados das cinco rodadas em CSV](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/benchmarks/ADR-001.csv)

**O saldo bateu nas 60 execuções, mas nem todo mundo conseguiu sacar.** Com uma conta só, o otimista imediato esgotou os retries em 1.338 dos 10.000 pedidos das cinco rodadas. Havia saldo para todos. Com backoff, os 10.000 passaram, mas a mediana do p99 ainda ficou acima de um segundo. O atômico atendeu os mesmos 10.000 pedidos com p99 mediano de 44,49 ms.

Vale colocar backoff em todo conflito? Com dez contas, os retries caíram de 1.969 para 1.453 por rodada na mediana, enquanto o p99 subiu de 721,98 para 845,52 ms. Por isso vamos acompanhar os dois números junto com a taxa de falhas antes de mudar a política de repetição.

No cenário C, os 25 ms passam com a linha travada no pessimista, depois de cada leitura com saldo no otimista e antes do SQL no atômico. Essa comparação só se aplica se o processamento puder ocupar essas posições. A ordem fixa também pode favorecer quem encontra o pool já aberto.

### Quem ficou na fila?

Na amostra do [artigo dos saques](https://imdanielreis.dev/blog/lock-optimistic-pessimistic-no-lock-atomic-update/), rodei o pessimista com quatro pedidos e 100 ms de pausa. Aos 128 ms, T1 já aparecia sem seta. Cada seta contínua aponta pra quem bloqueava a sessão naquele instante.

```mermaid
flowchart LR
  T4 -->|espera| T3
  T3 -->|espera| T2
  T1
  linkStyle 0,1 stroke:#58a6ff,stroke-width:2px
```

Quem espera também pode estar na frente de outra sessão na fila. Pra conferir, compare o PID com [pg_blocking_pids](https://www.postgresql.org/docs/16/functions-info.html) na mesma amostra. Uma espera curta pode escapar da coleta.

| Sinal | O que conferir antes de mudar a estratégia |
| --- | --- |
| Vários pedidos esperando pela mesma conta | Quanto tempo cada transação segura o lock e o que pode sair desse intervalo? |
| Muitos retries com poucas esperas observadas | Quantos `UPDATE` falharam na comparação da versão? Quanto trabalho foi repetido? |
| `55P03` | O tempo de espera cabe no prazo do pedido? |
| Saldo divergente sem fila visível | O valor gravado veio de uma leitura antiga? Compare os saques aprovados com a variação do saldo. |

Os 790 retries pertencem à rodada otimista com 50 pedidos. Contar setas de uma fotografia não mede o trabalho repetido ao longo da rodada.

## Limites e revisão da decisão

Se o banco confirmou o saque e a resposta se perdeu, repetir o mesmo comando pode descontar o valor duas vezes. A versão da conta não identifica o pedido. Idempotência, transferências entre contas e publicação de eventos precisam de garantias próprias. O laboratório mede débitos em uma conta por pedido.

Vamos rever a escolha se o p99 ultrapassar o prazo do serviço, se aumentarem os conflitos por pedido, os timeouts ou os deadlocks, ou se a espera por conexão começar a dominar a latência. Para investigar, compare o tempo no pool com o tempo no banco. No [primeiro laboratório](../00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md), `pg_blocking_pids` ajuda a descobrir quem está segurando a fila. Um saldo divergente exige investigação imediata, mesmo com a latência em dia.

## Como conferir

Use um banco de testes com permissão para criar schemas. A cada execução, o laboratório cria a tabela `accounts` num schema próprio e remove o schema no final. Com o ambiente do [README](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md) pronto, rode a partir da raiz:

```bash
cd 00-concurrency-and-locks/02-pessimistic-vs-optimistic
npm test
npm run dev -- --article
npm run benchmark -- --rounds=5
```

O playground (`npm run playground` na raiz) permite variar os saques em uma única conta. Os três cenários da tabela rodam pelo benchmark.
