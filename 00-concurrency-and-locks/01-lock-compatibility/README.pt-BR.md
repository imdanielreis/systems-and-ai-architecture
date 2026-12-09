[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 01 - Lock Compatibility & Intent Locks

Laboratório prático em Node.js puro (`pg`) para validar a matriz de compatibilidade de locks, bloqueios de intenção (_Intent Locks_) e comportamento transacional diretamente nas views internas do banco (`pg_locks`).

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
  - **Evidência na `pg_locks`:** Ambas as conexões adquirem `RowExclusiveLock` (`granted: true`) na tabela `accounts` simultaneamente (provando compatibilidade `IX + IX`), enquanto a segunda conexão fica bloqueada aguardando `ShareLock` (`granted: false`) no `transactionid` da primeira até estourar o `lock_timeout`.
- [ ] **Compatibilidade de Leitura Compartilhada (`SELECT ... FOR SHARE`)** (`S + S`)
- [ ] **Conflito Leitura Compartilhada vs. Escrita (`FOR SHARE` vs. `UPDATE`)** (`S vs X`)
- [ ] **Leitura Não-Bloqueante via MVCC (`SELECT` comum vs. `UPDATE`)**

## Como Executar

1. Na raiz do repositório, suba a infraestrutura do banco:

   ```bash
   docker compose up -d
   ```

2. Na pasta deste experimento, instale as dependências e execute o script:
   ```bash
   npm install
   npm run dev
   ```
