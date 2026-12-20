# ADR-002: Proteção contra Write Skew e Escolha de Níveis de Isolamento no PostgreSQL

- **Status:** Aceito
- **Data:** 2026-12-19
- **Módulos Relacionados:**
  - [`00-concurrency-and-locks/01-lock-compatibility`](../00-concurrency-and-locks/01-lock-compatibility/README.pt-BR.md)
  - [`00-concurrency-and-locks/02-pessimistic-vs-optimistic`](../00-concurrency-and-locks/02-pessimistic-vs-optimistic/README.pt-BR.md)
  - [`00-concurrency-and-locks/03-isolation-and-write-skew`](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md)

## Contexto

No [ADR-001](./ADR-001-concurrency-control-account-balances.md), o problema cabia em **uma única linha**: dois saques disputando o saldo da mesma conta. Aqui a regra cruza **várias linhas** ao mesmo tempo: _"um turno nunca pode ficar com menos de 1 médico de plantão"_.

No laboratório `03-isolation-and-write-skew`, o turno 1 começa com 2 médicos ativos (`Ana` e `Bruno`). Duas transações concorrentes (`conn1` e `conn2`) consultam o turno ao mesmo tempo, veem `2 > 1` e cada uma tenta tirar um médico **diferente** do plantão:

- Em `READ COMMITTED`, cada consulta enxerga os dados commitados até o início daquela consulta. Aqui as duas leituras acontecem antes do primeiro `COMMIT`. Como Ana e Bruno atualizam linhas diferentes, os dois conseguem sair.
- Em `REPEATABLE READ`, cada transação usa seu próprio snapshot estável. As duas enxergam os mesmos 2 médicos neste teste. Congelar a leitura não resolve a dependência entre as decisões.
- Em `SERIALIZABLE`, o PostgreSQL usa SSI (_Serializable Snapshot Isolation_). O `SIReadLock` ajuda a rastrear dependências sem bloquear quem escreve. O banco pode abortar uma transação preventivamente com `40001`, inclusive durante uma instrução. No cenário clássico do lab aconteceu no `COMMIT` de `conn2`. A aplicação não pode depender de quem vai perder a disputa nem de quando isso vai acontecer.
- Em `READ COMMITTED + FOR UPDATE`, travamos as linhas ativas em ordem de `id`. Depois da espera, o PostgreSQL reavalia o `WHERE` na versão atualizada da linha de Ana. Ela deixou de atender ao filtro. Sobra Bruno, que recusa a própria saída.
- Também dá pra travar só a linha do turno em `shifts` e consultar os médicos **na próxima instrução**, já com o lock adquirido. Em `READ COMMITTED` essa consulta começa com um novo snapshot.

A pergunta que orientou esta decisão foi: **se o `SERIALIZABLE` deixa os dois avançarem na leitura, quando vale a pena esperar na fila do `FOR UPDATE`?**

## Decisão

1. Para a saída de plantão, em um turno pequeno e muito disputado, usar **`READ COMMITTED + SELECT ... FOR UPDATE` nos médicos ativos**, com transação curta. Essa é a operação que reproduzimos no laboratório.
2. Quando a regra envolver a composição do turno (entrada, saída, exclusão ou transferência), preferir **travar o turno** se conseguirmos aplicar o mesmo protocolo em todos os caminhos de escrita. Numa transferência, travar os dois turnos em ordem de `id` antes de validar a cobertura de cada um. Isso vale também pro job que roda de madrugada e pro ajuste manual do administrador.
3. Para predicados dinâmicos ou regras que cruzam tabelas sem um ponto claro de sincronização, usar **`SERIALIZABLE`** nas transações que participam da regra. Aqui escolhemos repetir a transação inteira em caso de `40001`, incluindo a leitura e a decisão. Definir limite, backoff exponencial com _full jitter_ e tratamento da falha final. Deixar efeitos externos, como avisar o médico, para depois do `COMMIT`.
4. Manter o contrato comum dos labs (`strategy`, `workers`, `thinkTimeMs` e `lockTimeoutMs`). Aplicar o timeout dentro da transação com `SELECT set_config('lock_timeout', $1, true)`. Adquirir locks em ordem consistente reduz o risco de deadlock. Ainda podemos receber `40P01` por outras dependências.

### Matriz de decisão

| Estratégia                          | Protege a regra do plantão?                             | O que observar                                                           |
| :---------------------------------- | :------------------------------------------------------ | :----------------------------------------------------------------------- |
| `READ COMMITTED` sem lock explícito | Não                                                     | Os dois commits podem passar sem erro                                    |
| `REPEATABLE READ`                   | Não                                                     | A leitura permanece estável, mas as escritas são disjuntas               |
| `SERIALIZABLE`                      | Sim, com as transações relevantes seguindo a estratégia | Aborts `40001`, tentativas por pedido e backoff                          |
| `FOR UPDATE` nos profissionais      | Sim, para essas saídas sobre o conjunto existente       | Espera, quantidade de linhas travadas e timeout `55P03`                  |
| `FOR UPDATE` no turno               | Sim, seguindo o protocolo acima                         | Uma fila por turno, inclusive para operações que poderiam avançar juntas |

Travar os registros encontrados não reserva um espaço para registros que ainda não existem. E inserir mais um médico ativo, por si só, não viola o mínimo de um. O problema dos _phantoms_ fica mais evidente se a regra mudar para _"no máximo 10 médicos por turno"_. Com 9 ativos, dois cadastros concorrentes podem enxergar a mesma vaga. O lock no turno funciona se os dois cadastros travarem o turno **antes** de contar.

A demonstração e o benchmark usam os mesmos métodos para [sair por nível de isolamento](../00-concurrency-and-locks/03-isolation-and-write-skew/model/leave-by-isolation.js), [travar os médicos](../00-concurrency-and-locks/03-isolation-and-write-skew/model/lock-professionals.js) ou [travar o turno](../00-concurrency-and-locks/03-isolation-and-write-skew/model/lock-shift.js). O exemplo manual do artigo omite as colunas auxiliares e o índice do laboratório. Para comparar latências, use o schema criado pelo benchmark.

### O que precisa continuar valendo

- Começar com pelo menos `minOnDuty` médicos e conferir o mínimo **em cada turno** no final. Somar tudo pode esconder um turno vazio.
- Separar saída confirmada, recusa pela regra, timeout, retries esgotados e outros erros. O mínimo pode ser preservado mesmo quando um pedido falha.
- O helper do lab repete só `40001`. Com `maxRetries = 0`, a primeira falha encerra o pedido. A demonstração com duas conexões força uma ordem específica e normalmente observa o conflito no segundo commit. O retry refaz a leitura e a decisão na conexão que recebeu o erro. No benchmark, o retry envolve a tentativa completa.
- Inspecionar `pg_locks` pelos PIDs dos workers, incluindo `tuple`, `page`, `relation` e `transactionid`. O plano de execução influencia a granularidade do `SIReadLock`. Uma amostra pode perder um lock de curta duração.

## O que medimos

### 1. Cenário clássico (2 conexões)

Em `READ COMMITTED` e `REPEATABLE READ` o turno ficou vazio. Em `SERIALIZABLE`, Bruno recebeu `40001`, abriu outra transação e recusou a saída (`refused_after_retry`). Nas duas estratégias de lock, Bruno esperou e ficou de plantão. Dá pra conferir quem estava bloqueando quem com `pg_blocking_pids`.

#### O que fecha o ciclo?

Ana leu a linha do Bruno antes que ele saísse. Bruno fez o mesmo com a linha da Ana. A seta tracejada vai de quem leu para quem tentou mudar aquela linha. Essa relação é uma antidependência de leitura e escrita (*rw-antidependency*).

```mermaid
flowchart LR
  Ana -.->|leu a linha do Bruno| Bruno
  Bruno -.->|leu a linha da Ana| Ana
  linkStyle 0,1 stroke:#c8a4ff,stroke-width:2px
```

O [laboratório](../00-concurrency-and-locks/03-isolation-and-write-skew/model/write-skew-scenario.js) registra os IDs lidos e as alterações antes do primeiro commit. No `REPEATABLE READ` as duas saídas passam. No `SERIALIZABLE` a primeira tentativa pode produzir o mesmo desenho, mas o `40001` obriga a aplicação a reavaliar o pedido se quiser tentar de novo.

Esse desenho explica as duas decisões do exemplo. Ele não expõe o estado interno do [SSI](https://wiki.postgresql.org/wiki/Serializable). O PostgreSQL acompanha combinações perigosas de dependências e pode abortar antes de conhecer um ciclo completo. Um `SIReadLock` sozinho não bloqueia a escrita nem identifica as duas pontas da seta.

Quando os dois travam primeiro a linha do turno, a seta contínua representa a espera observada. Bruno só consulta a escala depois de obter o lock. Esse é o ponto que muda a decisão dele.

```mermaid
flowchart LR
  Bruno -->|espera pelo turno| Ana
  linkStyle 0 stroke:#58a6ff,stroke-width:2px
```

### 2. Benchmark de contenção (30 workers)

Na primeira execução, com pool frio e 30 pedidos, medimos **56 ms** no p95 do lock nos médicos e **142 ms** no SSI. Com essa amostra o p95 era o segundo maior tempo. E o relógio já estava correndo enquanto o driver abria as conexões.

Repetimos o teste no PostgreSQL 16.0 local (Docker, ARM64), Node.js 26.8.1, 30 médicos por turno e mínimo de 1. Abrimos as conexões antes de disparar os workers, alternamos a ordem das estratégias e descartamos uma rodada de aquecimento. Desligamos a coleta de locks durante a medição. Cada célula abaixo é o **p95 de 900 pedidos** (30 rodadas × 30 workers), incluindo recusas, falhas, retries e espera. Limite de 10 retries, backoff de 5 até 100 ms com jitter e `lock_timeout` de 3 s.

| Cenário        | Lock nos médicos | Lock no turno | SSI + retry |
| :------------- | ---------------: | ------------: | ----------: |
| 1 turno, 0 ms  |         18,52 ms |      25,94 ms |   102,95 ms |
| 1 turno, 5 ms  |        208,08 ms |     228,84 ms |   335,32 ms |
| 3 turnos, 0 ms |         11,49 ms |      13,11 ms |    75,24 ms |

Com 1 turno e 0 ms, cada estratégia confirmou 870 saídas e recusou 30 pela regra. O SSI fez em média 3,13 retries por pedido e sorteou 28,02 ms de backoff por pedido. Essa média não pode ser subtraída do p95 para calcular o tempo de banco.

Com 5 ms de trabalho após a leitura, a fila também ficou cara. No SSI foram 870 saídas, 26 recusas e **4 pedidos que esgotaram os retries**. Nenhum turno ficou vazio. Se olhássemos só a invariante, as quatro falhas passariam despercebidas.

Com 3 turnos distribuímos 10 pedidos por turno. Agora temos 90 médicos e ninguém precisa ter a saída recusada. Mudaram a disputa e o tamanho da escala. Para investigar só o efeito de aumentar os workers, mantenha fixos os médicos e os turnos.

## Limites e revisão da decisão

Os tempos valem para essa carga local. O lock no turno exige uma consulta a mais. O lock nos médicos percorre o conjunto ativo. O SSI pode repetir trabalho. Medir de novo quando mudar o tamanho do plantão, a distribuição das requisições ou o tempo dentro da transação. Acompanhar p95/p99, vazão, erros por pedido, `40001` por tentativa, `40P01` e `55P03` junto com o SLA do serviço.

## Como conferir

Com o PostgreSQL do projeto disponível, execute:

```bash
cd 00-concurrency-and-locks/03-isolation-and-write-skew
npm test
npm run dev
npm run benchmark -- 30 30 30 0 1 1
npm run benchmark -- 30 30 30 5 1 1
npm run benchmark -- 30 30 30 0 3
```

O benchmark retorna código de saída 1 se houver falha técnica ou violação do mínimo. Confira os [resultados completos](../00-concurrency-and-locks/03-isolation-and-write-skew/docs/benchmark.json) e varie os parâmetros no [laboratório](../00-concurrency-and-locks/03-isolation-and-write-skew/README.pt-BR.md).

Referências do PostgreSQL: [isolamento](https://www.postgresql.org/docs/16/transaction-iso.html), [consistência na aplicação](https://www.postgresql.org/docs/16/applevel-consistency.html) e [tratamento de falhas de serialização](https://www.postgresql.org/docs/16/mvcc-serialization-failure-handling.html).
