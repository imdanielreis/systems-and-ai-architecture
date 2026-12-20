[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 01 - Lock Compatibility & Intent Locks

Laboratório prático em Node.js puro (`pg`) para validar a matriz de compatibilidade de locks, bloqueios de intenção (_Intent Locks_) e comportamento transacional diretamente nas views internas do banco (`pg_locks`).

A matriz é uma analogia. No PostgreSQL, o nome do modo de tabela é `RowExclusiveLock`. No playground, escolha dois INSERTs na mesma chave e `lock_timeout` de 1.000 ms. Com 300 ms de espera, o COMMIT de conn1 provoca chave duplicada e o ROLLBACK deixa conn2 inserir. Com 1.500 ms, conn2 atinge o timeout. Compare o XID nas duas linhas e procure o PID de conn1 em `blocked_by`.

Use um banco de laboratório com permissão para criar schemas. Cada execução cria a tabela `accounts` no próprio schema e remove o schema ao terminar. Os testes (`npm test`) também rodam em schemas isolados.

## Por onde começar no código

Abra [insert-keys.js](./models/insert-keys.js) e acompanhe as duas conexões. O que acontece com o segundo `INSERT` se você trocar só o ID? Depois, em [update-row.js](./models/update-row.js), veja por que o segundo `UPDATE` precisa esperar mesmo sem inserir uma chave.

## Como ler o grafo no playground

A seta azul contínua vai de T2 (Maria) pra T1 (João). Os PIDs nas caixas permitem conferir a mesma espera na tabela.

Escolha a mesma chave e deixe João segurar a caixa por 1.500 ms. Se aparecer `T2 → T1`, a Maria está esperando o João. Procure o PID da Maria na tabela de locks e confira o `blocked_by` na linha com `granted = false`. Agora troque a chave. A seta continua lá? Uma espera curta pode acabar antes da captura. Com `thinkTimeMs` em zero, João segue direto pro `COMMIT` ou `ROLLBACK` e o laboratório pula a captura.

## Modelo Conceitual

### Tipos de Bloqueios e Nuances MVCC

![Tipos de Bloqueios](./docs/lock-types.png)

### Matriz de Compatibilidade

![Matriz de Compatibilidade de Locks](./docs/lock-compatibility-matrix.png)

### Granularidade e Contenção

![Níveis de Bloqueios e Contenção](./docs/lock-granularity-and-contention.png)

## Mapeamento Teórico vs. PostgreSQL

| Conceito                    | Modo no PostgreSQL (`pg_locks`)             | Comportamento Observado                                                                           |
| :-------------------------- | :------------------------------------------ | :------------------------------------------------------------------------------------------------ |
| **IX** (_Intent Exclusive_) | `RowExclusiveLock` (em `relation`)          | Adquirido na tabela durante `INSERT`/`UPDATE`/`DELETE`. Compatível com outros `RowExclusiveLock`. |
| **X** (_Exclusive_)         | `ExclusiveLock` (em `transactionid`)        | Cada transação de escrita trava seu próprio XID até o `COMMIT` ou `ROLLBACK`.                     |
| **S** (_Shared_ / Fila)     | `ShareLock` (em `transactionid` ou `tuple`) | Solicitado quando uma transação aguarda outra liberar uma chave/tupla (`granted = false`).        |

## Reproduzindo o artigo

Rode `npm run dev` para ver João e Maria disputando a caixa 3. No playground, mantenha o `lock_timeout` da Maria em 1.000 ms e varie o tempo do João. Em [insert-keys.js](./models/insert-keys.js), o terceiro argumento de `set_config` é `true`. É o equivalente ao `SET LOCAL` do artigo, com o tempo escolhido no playground.

| Cenário               | O que experimentar        | O que observar                                                                               |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| `insert_same_pk`      | João termina em 300 ms    | Com `COMMIT`, Maria recebe `23505`. Com `ROLLBACK`, ela insere.                              |
| `insert_same_pk`      | João demora 1.500 ms      | Maria recebe `55P03`. Na espera, procure o `ShareLock` com `granted = false` no XID do João. |
| `insert_different_pk` | Maria usa a caixa ao lado | Os dois `INSERT` podem avançar juntos.                                                       |
| `update_same_row`     | João confirma em 300 ms   | Os dois débitos passam em sequência. A conta começa com 1.000 e termina com 850.             |

## Próximos experimentos

- [ ] **Compatibilidade de Leitura Compartilhada (`SELECT ... FOR SHARE`)** (`S + S`)
- [ ] **Conflito Leitura Compartilhada vs. Escrita (`FOR SHARE` vs. `UPDATE`)** (`S vs X`)
- [ ] **Leitura Não-Bloqueante via MVCC (`SELECT` comum vs. `UPDATE`)**

## Como Executar

### Opção 1: Playground Interativo (Recomendado)

1. Na raiz do repositório, suba o banco de dados, instale as dependências e inicie o playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Acesse [http://localhost:3000](http://localhost:3000) e selecione **`01 · Fila de Espera e Compatibilidade de Locks`** (`01-lock-compatibility`). É possível alternar entre `insert_same_pk`, `update_same_row` e `insert_different_pk`, além de ajustar `thinkTimeMs` e `lockTimeoutMs`.

### Opção 2: CLI

1. Na raiz do repositório, suba a infraestrutura do banco:

   ```bash
   docker compose up -d
   ```

2. Na pasta deste experimento, instale as dependências e execute o script:

   ```bash
   npm install
   npm run dev
   ```
