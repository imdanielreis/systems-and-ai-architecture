# 04 · Deadlock no PostgreSQL
> Português (Brasil) · [English](./README.md)

Alice manda um Pix pro Bruno. Bruno manda outro pra Alice. Cada um trava a própria conta e precisa da conta do outro pra terminar. **Quem solta o primeiro lock?**

No [artigo sobre deadlocks](https://imdanielreis.dev/blog/deadlocks-lock-ordering-explained/), a gente acompanha o impasse. Aqui você provoca o ciclo no PostgreSQL, muda a ordem dos locks e confere quais Pix chegaram ao extrato.

## Veja o ciclo no playground

Use Node.js 22 ou mais recente, npm e Docker Compose v2. Na raiz do repositório, confira se `.env.development` aponta para o banco de testes. Verifique `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD` e `POSTGRES_DB`. O usuário precisa poder criar schemas. Cada execução cria um schema exclusivo e o remove ao terminar normalmente.

```bash
npm ci
docker compose up -d --wait postgres
npm run playground
```

Abra [Deadlocks e ordenação de locks](http://localhost:3000/#04-deadlock). Se alterou `PLAYGROUND_PORT`, ajuste a porta. Execute **1A**, depois **1B** e **1C**. Mantenha os demais parâmetros iguais.

| Cenário | O que muda | O que aconteceu na [execução registrada](./docs/scenarios.log) |
| --- | --- | --- |
| 1A | Cada Pix trava primeiro a conta de origem | 1 deadlock, 1 retry e 2 commits em 1.301 ms |
| 1B | Ambos começam pela conta de menor ID | 2 commits em 209 ms, sem deadlock |
| 1C | Mesma inversão do 1A, sem retry | 1 commit e 1 pedido com `DEADLOCK_EXHAUSTED` |

Reparou que o **1C deu OK**? O laboratório esperava que um pedido falhasse. Veja `statuses` pra saber quem terminou e `reconciled` pra conferir se os saldos batem com os commits. Os tempos são daquela rodada, medidos em `totalTimeMs`. No artigo, outra execução de 1A e 1B levou 1.303 ms e 253 ms.

Agora rode **5A** e procure uma amostra com três sessões esperando. Siga a seta contínua de quem espera até quem bloqueia. Alice e Bruno fecham o ciclo vermelho. A seta da Karla fica azul. Ela está esperando, mas ninguém no ciclo precisa de um lock dela. Compare com a tabela de locks da mesma amostra.

## Rode pelo terminal

Com o PostgreSQL ligado, abra outro terminal na raiz. O primeiro comando `dev` roda só o trio inicial. O último roda os 18 cenários.

```bash
cd 00-concurrency-and-locks/04-deadlock
npm ci
npm run dev -- 1A 1B 1C
npm test
npm run dev
```

Cada conta começa com R$ 100. Os workers recebem os valores em centavos inteiros e a reconciliação usa a mesma unidade.

## Reproduzindo o artigo

| Cenário      | O que investigar                                                                |
| ------------ | ------------------------------------------------------------------------------- |
| 1A / 1B / 1C | Duas transferências opostas, com retry, ordenação ou nenhuma das duas proteções |
| 2A / 2B / 2C | Cinco transferências, `UPDATE` condicional, sem ordem, com ordem e sem retry    |
| 3A / 3B      | Dois `SELECT FOR UPDATE`, com e sem inversão                                    |
| 4A / 4B      | Uma leitura ordenada, com validação antecipada ou só o `CHECK` para o saldo     |
| 4C / 4D      | Transferir R$ 150 com R$ 100. Compare `23514` e `INSUFFICIENT_FUNDS`            |
| 5A / 5B      | Terceira sessão fora do ciclo e dois pares independentes                        |
| 6A / 6B      | `lock_timeout` de 300 ou 4.000 ms com `deadlock_timeout` de 1 s                 |
| 7A / 7B      | Oito Pix em 16 contas, uma conta quente ou pares disjuntos                      |

A suíte assume PostgreSQL 16 com `deadlock_timeout = 1s`. A barreira sincroniza a primeira tentativa nos cenários de duas transferências invertidas e nos pares independentes do 5B. Nos testes de estresse, quem consegue saldo depende da ordem de execução. O monitor coleta mudanças a cada 100 ms por padrão. `peakWaitMs` é a maior espera individual vista em uma amostra.

`OK` indica que o experimento reproduziu o comportamento esperado, inclusive uma falha intencional. `INCONCLUSIVE` indica que faltou evidência. `FAILED` indica resultado inesperado ou violação da integridade. Os dois últimos geram código de saída 1. Confira os status de cada pedido.

## Por onde começar no código

Comece pelo [Pix com dois UPDATEs](./models/basic.js) do 1A. Se Alice envia dinheiro pro Bruno, dá pra atualizar a conta do Bruno primeiro? Compare os IDs no 1A e no 1B em [scenarios.js](./models/scenarios.js). A ordem dos locks muda. Quem paga e quem recebe continua igual.

No [UPDATE condicional](./models/conditional.js), olhe o `WHERE`. Depois compare [dois SELECTs](./models/separate.js) com [um SELECT ordenado](./models/single.js). Em que momento cada Pix já travou as duas contas?

Cada modelo chama [runWithRetry](./models/retry-helper.js). É ali que a transação começa, termina e, em caso de `40P01`, pode ser refeita desde o início.

No 1A, a barreira espera cada Pix travar sua primeira conta. No 1B, ambos começam pela conta 1 e a barreira fica desligada. Se o primeiro esperasse o segundo pegar a mesma chave, como ele ia conseguir terminar?

O [executor dos lotes](./models/postgres-account.js) coordena as sessões e o observador.

O [log original](deadlock-evidence.log) chama o 2C de `UPDATE direto`. Para repetir o cenário hoje, use o `UPDATE` condicional do 2C, sem ordenar e sem retry. A quantidade de abortos pode mudar.

## Benchmark

Na pasta do laboratório de deadlock, rode o comando abaixo.

```bash
npm run --silent benchmark -- 30 5 3 100 5 0 > minha-rodada.json
```

Em ordem, os argumentos são rodadas, workers (1 a 50), contas (2 a 1.000), espera simulada em ms, máximo de retries e monitor (0 ou 1). Para 5 workers e 3 contas usamos os cinco Pix originais. Outras combinações usam Pix de R$ 1 alternando a direção em pares sucessivos. Para comparar o mesmo conjunto de transferências, mantenha workers e contas fixos.

O benchmark aquece as conexões, descarta a primeira rodada de cada estratégia e alterna a ordem das cinco variantes. A latência inclui as novas tentativas e o backoff. A vazão divide os commits pela soma das durações dos lotes, sem preparação das contas. A coleta de locks vem desligada para reduzir interferência. Com zero retries o processo pode sair com código 1 por falha técnica e ainda produzir o JSON.

- [Primeira suíte, antes da refatoração](deadlock-evidence.log)
- [Resumo dos 18 cenários e grafo do 5A](docs/scenarios.log)
- [Benchmark com 30 rodadas](docs/benchmark.json)
- [ADR-003](../../05-architecture-rfcs-adrs/ADR-003-deadlocks-and-lock-ordering-in-postgresql.md)
