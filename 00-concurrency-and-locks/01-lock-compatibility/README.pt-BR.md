[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 01 - Lock Compatibility & Intent Locks

Laboratório prático em Node.js puro (`pg`) para validar a matriz de compatibilidade de locks, bloqueios de intenção (_Intent Locks_) e comportamento transacional diretamente nas views internas do banco (`pg_locks`).

A matriz é uma analogia. No PostgreSQL, o nome do modo de tabela é `RowExclusiveLock`. No playground, escolha dois INSERTs na mesma chave e `lock_timeout` de 1.000 ms. Com 300 ms de espera, o COMMIT de conn1 provoca chave duplicada e o ROLLBACK deixa conn2 inserir. Com 1.500 ms, conn2 atinge o timeout. Compare o XID nas duas linhas e procure o PID de conn1 em `blocked_by`.

Use um banco de laboratório. A simulação recria `accounts`. Os testes (`npm test`) criam e removem um esquema próprio.

## Por onde começar no código

Abra [insert-keys.js](./models/insert-keys.js) e acompanhe as duas conexões. O que acontece com o segundo `INSERT` se você trocar só o ID? Depois, em [update-row.js](./models/update-row.js), veja por que o segundo `UPDATE` precisa esperar mesmo sem inserir uma chave.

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

## Cenários Validados

- [x] **Conflito de Chave Primária em `INSERT` Simultâneo (`proveConcurrentInsertLockConflict`)**
  - **Evidência na `pg_locks`:** Ambas as conexões adquirem `RowExclusiveLock` (`granted: true`) na tabela `accounts` simultaneamente, enquanto a segunda conexão fica bloqueada aguardando `ShareLock` (`granted: false`) no `transactionid` da primeira até estourar o `lock_timeout`.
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

2. Acesse [http://localhost:3000](http://localhost:3000) e selecione **`01 · Fila de Espera e Compatibilidade de Locks`** (`01-lock-compatibility`). É possível alternar entre `insert_same_pk`, `update_same_row` e `insert_different_pk`, além de ajustar `holdTimeMs` e `lockTimeoutMs`.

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
