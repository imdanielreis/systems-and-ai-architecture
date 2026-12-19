[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 03 - Isolation Levels and Write Skew

Hands-on Node.js (`pg`) lab demonstrating the **Write Skew** anomaly in PostgreSQL across isolation levels and comparing two protections: `SERIALIZABLE` (SSI / `SQLSTATE 40001`) and pessimistic row locking (`SELECT ... FOR UPDATE`).

Use a lab database. Running the experiment recreates the `shifts` and `professionals` tables.

## Scenarios Compared

- **`READ COMMITTED`:** Each query sees the latest committed snapshot. Both transactions read 2 active doctors on duty and update **different** rows (`Ana` and `Bruno`). Both commits succeed, leaving 0 doctors on duty (violating `minOnDuty = 1`).
- **`REPEATABLE READ` (Snapshot Isolation):** Both transactions operate on the same frozen snapshot, but PostgreSQL only checks write-write conflicts on the **same** row. Disjoint updates still commit and produce Write Skew.
- **`SERIALIZABLE` (SSI):** Tracks predicate read locks (`SIReadLock`, visible in `pg_locks` before `COMMIT` when filtering `locktype IN ('relation', 'transactionid', 'tuple', 'page')`). When `conn2` attempts to commit, PostgreSQL detects the read-write dependency cycle and aborts it with `SQLSTATE 40001`.
- **`READ COMMITTED + SELECT ... FOR UPDATE`:** Acquires row locks in deterministic `ORDER BY id` order. `conn2` blocks until `conn1` commits, re-evaluates the query with the updated state (1 active doctor left), and rolls back by business rule without needing `40001` retries.

## How to Run

### Option 1: Unified Playground (Recommended)

1. From the repository root, start PostgreSQL, install dependencies, and run the playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Open [http://localhost:3000](http://localhost:3000) and select **`03 · Níveis de Isolamento e Write Skew`** (`03-isolation-and-write-skew`).

### Option 2: CLI

1. From the repository root, start PostgreSQL:

   ```bash
   docker compose up -d
   ```

2. Inside this lab folder, install dependencies and run all scenarios with the comparative summary table:

   ```bash
   npm install
   npm run dev
   ```

## Measured Contention Result (30 Concurrent Workers)

In the Lab 03 contention benchmark (`workers = 30`, `minOnDuty = 1`, `holdMs = 0`):

- **`READ COMMITTED + SELECT ... FOR UPDATE`:** `p95 = 56 ms` (ordered queue inside PostgreSQL; each worker runs once with no discarded work).
- **`SERIALIZABLE` (SSI + `40001` retry):** `p95 = 142 ms` (~2.5x higher tail latency due to `40001` aborts, discarded work, and jittered backoff).

## Architecture & Documentation

- **Timeline Diagram:** [`docs/write-skew-timeline.drawio`](./docs/write-skew-timeline.drawio)
- **Decision Matrix (ADR-002):** [`../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md`](../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md)
