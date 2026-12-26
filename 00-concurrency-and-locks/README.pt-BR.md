# 00 · Concorrência e locks

> Português (Brasil) · [English](./README.md)

Escolha uma pergunta e abra o código. Depois, rode o cenário pelo README do laboratório e compare o resultado com o que você esperava.

| Laboratório                                          | Pergunta                                                              | Onde começar                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01](./01-lock-compatibility/README.pt-BR.md)        | Por que um INSERT espera e o outro passa?                             | [insert-keys](./01-lock-compatibility/models/insert-keys.js), [update-row](./01-lock-compatibility/models/update-row.js)                                                                                                                                       |
| [02](./02-pessimistic-vs-optimistic/README.pt-BR.md) | Dois saques foram aprovados. Por que o saldo só caiu uma vez?         | [no-lock](./02-pessimistic-vs-optimistic/models/no-lock.js), [pessimistic](./02-pessimistic-vs-optimistic/models/pessimistic.js), [optimistic](./02-pessimistic-vs-optimistic/models/optimistic.js), [atomic](./02-pessimistic-vs-optimistic/models/atomic.js) |
| [03](./03-isolation-and-write-skew/README.pt-BR.md)  | Se cada médico atualizou a própria linha, como o plantão ficou vazio? | [leave-by-isolation](./03-isolation-and-write-skew/model/leave-by-isolation.js), [lock-professionals](./03-isolation-and-write-skew/model/lock-professionals.js), [lock-shift](./03-isolation-and-write-skew/model/lock-shift.js)                              |
| [04](./04-deadlock/README.pt-BR.md)                  | Se os dois Pix têm saldo, por que um deles aborta?                    | [basic](./04-deadlock/models/basic.js), [conditional](./04-deadlock/models/conditional.js), [separate](./04-deadlock/models/separate.js), [single](./04-deadlock/models/single.js)                                                                             |

A [classe Database](./infra/database.js) abre conexões e cria pools. Use um banco de laboratório com permissão para criar schemas. Cada execução cria e remove o próprio schema. Dá pra rodar os labs 01 e 02 ao mesmo tempo. Mesmo com o nome `accounts` nos dois, cada um trabalha com a sua tabela. Veja como funciona na [classe AccountsDatabase](./infra/accounts-database.js).

## Como conferir os artigos

Na pasta `00-concurrency-and-locks`, rode `node --test consistency.test.js`. A suíte usa as dependências dos labs e confere os links locais, os cenários do playground e as tabelas dos ADRs contra as medições salvas. Também compara o sentido das setas nos diagramas Mermaid e verifica a legenda do playground. Pode rodar com o PostgreSQL desligado.

Tem uma cópia do blog na sua máquina? Aponte `BLOG_DIR` pra raiz dela. Sem essa variável, os testes que leem os posts ficam marcados como ignorados.

```bash
BLOG_DIR=/caminho/para/imdanielreis.dev node --test consistency.test.js
```

Esses testes comparam o que foi publicado com o registro daquela rodada. Pra conferir o que acontece no banco hoje, suba o PostgreSQL e rode `npm test` dentro de cada lab. O relógio pode marcar outro tempo. O saldo precisa bater com o que foi aprovado e o plantão precisa respeitar o mínimo nos cenários protegidos.
