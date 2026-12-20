[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 01 - Lock Compatibility & Intent Locks

Hands-on laboratory built with pure Node.js (`pg`) to empirically validate lock compatibility matrices, intent locks, and transactional concurrency behavior directly through PostgreSQL internal views (`pg_locks`).

The matrix is an analogy. PostgreSQL calls the table lock `RowExclusiveLock`. Try two INSERTs on the same key with a 1,000 ms lock timeout. At 300 ms, a COMMIT by conn1 causes a duplicate key error and a ROLLBACK lets conn2 insert. At 1,500 ms, conn2 times out. Match the XIDs and look for the PID of conn1 in `blocked_by`.

Use a lab database with permission to create schemas. Each run creates `accounts` in its own schema and drops the schema when it finishes. Integration tests (`npm test`) also use isolated schemas.

## Where to start in the code

Follow both connections in [insert-keys.js](./models/insert-keys.js). What happens to the second insert if you change only its ID? Compare that with [update-row.js](./models/update-row.js). Why does the second update wait?

## Reading the graph in the playground

The solid blue arrow points from T2 (Maria) to T1 (João). Match the PIDs in the boxes to the lock table.

Use the same key and hold the first transaction for 1,500 ms. If you see `T2 → T1`, session 2 is waiting for session 1. Match its PID to the row with `granted = false` and check `blocked_by`. Now try different keys. Brief waits can end before the sample is taken. With `thinkTimeMs` set to zero, João proceeds directly to `COMMIT` or `ROLLBACK` and the lab skips the snapshot.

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

## Reproducing the article

Run `npm run dev` for the conflict on key 3. In the playground, keep the second session's timeout at 1,000 ms. In [insert-keys.js](./models/insert-keys.js), `set_config` with a third argument of `true` applies the configured timeout to the current transaction, just like `SET LOCAL`.

| Scenario              | Try this             | Expected result                                                              |
| --------------------- | -------------------- | ---------------------------------------------------------------------------- |
| `insert_same_pk`      | Finish after 300 ms  | A commit causes `23505`. A rollback lets the second insert succeed.          |
| `insert_same_pk`      | Hold for 1,500 ms    | Look for an ungranted `ShareLock` on the first transaction ID, then `55P03`. |
| `insert_different_pk` | Insert distinct keys | Both inserts can proceed together.                                           |
| `update_same_row`     | Commit after 300 ms  | Both debits apply in sequence, taking the balance from 1,000 to 850.         |

## Future experiments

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

2. Open [http://localhost:3000](http://localhost:3000) and select **`01 · Fila de Espera e Compatibilidade de Locks`** (`01-lock-compatibility`). You can switch between `insert_same_pk`, `update_same_row`, and `insert_different_pk`, and adjust `thinkTimeMs` and `lockTimeoutMs`.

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
