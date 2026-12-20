# 04 · Deadlock no PostgreSQL

Alice manda um Pix pro Bruno. Bruno manda outro pra Alice. Se cada um começar travando a própria conta, quem consegue terminar?

## Por onde começar no código

Comece pelo [Pix com dois UPDATEs](./models/basic.js) do 1A. Se Alice envia dinheiro pro Bruno, dá pra atualizar a conta do Bruno primeiro? Compare os IDs no 1A e no 1B em [scenarios.js](./models/scenarios.js). A ordem dos locks muda. Quem paga e quem recebe continua igual.

No [UPDATE condicional](./models/conditional.js), olhe o `WHERE`. Depois compare [dois SELECTs](./models/separate.js) com [um SELECT ordenado](./models/single.js). Em que momento cada Pix já travou as duas contas?

Cada modelo chama [runWithRetry](./models/retry-helper.js). É ali que a transação começa, termina e, em caso de `40P01`, pode ser refeita desde o início.

## Como rodar

Na raiz do projeto, configure o `.env.development` e suba o PostgreSQL do laboratório. Use um banco de testes com permissão para criar schemas. Cada execução cria um schema exclusivo, prepara os dados e remove o schema ao encerrar normalmente. O saldo inicial é R$ 100 por conta. Os valores de entrada dos workers e a reconciliação usam **centavos inteiros**.

```bash
docker compose up -d postgres
npm install
cd 00-concurrency-and-locks/04-deadlock
npm ci
npm test
npm run dev -- 1A 1B 1C
npm run dev
```

No playground, rode `npm run playground` na raiz e abra [localhost:3000](http://localhost:3000). Escolha **04 · Deadlocks e ordenação de locks**. No cenário 5A, selecione uma amostra com três sessões esperando. A seta contínua aponta pra quem bloqueia. No 5A, o caminho vermelho liga Bruno e Alice. A seta da Karla fica azul porque ela espera fora do ciclo. Confira a tabela de locks daquela mesma amostra.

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

## Reproduzindo o artigo

| O que quero ver                                            | Cenários       | Onde olhar                                     |
| ---------------------------------------------------------- | -------------- | ---------------------------------------------- |
| Alice e Bruno disputando as contas                         | 1A, 1B, 1C     | [Dois UPDATEs](models/basic.js)                |
| Os cinco Pix da Karla, da Alice e do Bruno                 | 2A, 2B, 2C     | [UPDATE condicional](models/conditional.js)    |
| A pausa entre um lock e outro                              | 3A, 3B         | [Dois SELECTs](models/separate.js)             |
| A pausa com as duas contas travadas e a validação do saldo | 4A, 4B, 4C, 4D | [Uma consulta ordenada](models/single.js)      |
| Karla esperando fora do ciclo                              | 5A             | [Terceira conexão](models/postgres-account.js) |
| Pares independentes e conta disputada                      | 5B, 7A, 7B     | [Pares de contas](models/scenarios.js)         |
| Qual relógio dispara primeiro                              | 6A, 6B         | [Timeout e retry](models/retry-helper.js)      |

Os 1.303 ms e 253 ms vieram de 1A e 1B. No 1A a barreira espera cada Pix travar sua primeira conta. No 1B ambos começam pela conta 1 e a barreira fica desligada. Se o primeiro esperasse o segundo pegar a mesma chave, como ele ia conseguir terminar?

O [log original](deadlock-evidence.log) chama o 2C de `UPDATE direto`. Para repetir o cenário hoje, use o `UPDATE` condicional do 2C, sem ordenar e sem retry. A quantidade de abortos pode mudar.

## Benchmark

```bash
npm run --silent benchmark -- 30 5 3 100 5 0 > minha-rodada.json
```

Em ordem, os argumentos são rodadas, workers (1 a 50), contas (2 a 1.000), espera simulada em ms, máximo de retries e monitor (0 ou 1). Para 5 workers e 3 contas usamos os cinco Pix originais. Outras combinações usam Pix de R$ 1 alternando a direção em pares sucessivos. Para comparar o mesmo conjunto de transferências, mantenha workers e contas fixos.

O benchmark aquece as conexões, descarta a primeira rodada de cada estratégia e alterna a ordem das cinco variantes. A latência inclui as novas tentativas e o backoff. A vazão divide os commits pela soma das durações dos lotes, sem preparação das contas. A coleta de locks vem desligada para reduzir interferência. Com zero retries o processo pode sair com código 1 por falha técnica e ainda produzir o JSON.

- [Primeira suíte, antes da refatoração](deadlock-evidence.log)
- [Resumo dos 18 cenários e grafo do 5A](docs/scenarios.log)
- [Benchmark com 30 rodadas](docs/benchmark.json)
- [ADR-004](../../05-architecture-rfcs-adrs/ADR-004-deadlocks-and-lock-ordering-in-postgresql.md)
