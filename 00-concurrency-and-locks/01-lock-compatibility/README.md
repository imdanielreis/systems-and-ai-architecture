[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 01 - Lock Compatibility & Intent Locks

Hands-on laboratory built with pure Node.js (`pg`) to empirically validate lock compatibility matrices, intent locks, and transactional concurrency behavior directly through PostgreSQL internal views (`pg_locks`).

## Conceptual Model

> _Note: Architecture diagrams below are currently annotated in Portuguese._

### Lock Types & MVCC Nuances

![Lock Types](./docs/lock-types.png)

### Lock Compatibility Matrix

![Lock Compatibility Matrix](./docs/lock-compatibility-matrix.png)

### Granularity & Contention

![Lock Granularity and Contention](./docs/lock-granularity-and-contention.png)

## Theory vs. PostgreSQL Mapping

| Concept                       | PostgreSQL Mode (`pg_locks`)                | Observed Behavior                                                                                                  |
| :---------------------------- | :------------------------------------------ | :----------------------------------------------------------------------------------------------------------------- |
| **IX** (_Intent Exclusive_)   | `RowExclusiveLock` (on `relation`)          | Acquired at table level during `INSERT`/`UPDATE`/`DELETE`. Compatible with other `RowExclusiveLock`s.              |
| **X** (_Exclusive_)           | `ExclusiveLock` (on `transactionid`)        | Each write transaction holds an exclusive lock on its own XID until `COMMIT` or `ROLLBACK`.                        |
| **S** (_Shared_ / Wait Queue) | `ShareLock` (on `transactionid` or `tuple`) | Requested when a transaction waits for another transaction to release a conflicting key/tuple (`granted = false`). |

## Validated Scenarios

- [x] **Concurrent Primary Key Conflict on `INSERT` (`proveConcurrentInsertLockConflict`)**
  - **`pg_locks` Evidence:** Both connections acquire `RowExclusiveLock` (`granted: true`) on `accounts` simultaneously (proving `IX + IX` compatibility), while the second connection blocks waiting for a `ShareLock` (`granted: false`) on the first transaction's `transactionid` until `lock_timeout` triggers.
- [ ] **Shared Read Compatibility (`SELECT ... FOR SHARE`)** (`S + S`)
- [ ] **Shared Read vs. Write Conflict (`FOR SHARE` vs. `UPDATE`)** (`S vs X`)
- [ ] **Non-Blocking Reads via MVCC (plain `SELECT` vs. `UPDATE`)**

## How to Run

### Option 1: Interactive Playground (Recommended)

1. From the repository root, start the database infrastructure, install dependencies, and launch the playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Open [http://localhost:3000](http://localhost:3000) and select **`01 · Fila de Espera e Compatibilidade de Locks`** (`01-lock-compatibility`). You can switch between `insert_same_pk`, `update_same_row`, and `insert_different_pk`, and adjust `holdTimeMs` and `lockTimeoutMs`.

### Option 2: CLI

1. From the repository root, start the database infrastructure:

   ```bash
   docker compose up -d
   ```

2. Inside this experiment directory, install dependencies and run the script:

   ```bash
   npm install
   npm run dev
   ```
