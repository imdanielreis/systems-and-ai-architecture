[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 03 - Isolation Levels and Write Skew

Hands-on Node.js (`pg`) lab demonstrating the **Write Skew** anomaly in PostgreSQL across isolation levels and comparing two protections: `SERIALIZABLE` (SSI / `SQLSTATE 40001`) and pessimistic row locking (`SELECT ... FOR UPDATE`).

Use a lab database with permission to create schemas. Each run creates a dedicated schema and drops it on completion.

## Where to start in the code

Follow one doctor from `BEGIN` to `COMMIT` or `ROLLBACK` in [leave-by-isolation.js](./model/leave-by-isolation.js). Only the isolation level changes across the three runs. The lab uses `afterRead` and `beforeCommit` to schedule the two sessions. Compare [locking the doctors](./model/lock-professionals.js) with [locking the shift](./model/lock-shift.js). When does the second session read the roster?

## Reading the graph in the playground

Dashed purple arrows show read/write dependencies. Solid blue arrows show lock waits. Check the legend before comparing runs.

With two doctors and a minimum of one, try `REPEATABLE READ`. Each doctor read the row the other tried to change. The lab reconstructs those dependencies from the IDs read and the writes before the first commit. A cycle can appear even when neither session is blocked. Compare the outcome after a `SERIALIZABLE` retry.

When locking the doctors or the shift, arrows point from a waiting session to its blocker in the PostgreSQL sample. With more than two workers, the graph is available for these two locking strategies. Short waits can escape sampling.

## Scenarios Compared

- **`READ COMMITTED`:** Each query sees the latest committed snapshot. Both transactions read 2 active doctors on duty and update **different** rows (`Ana` and `Bruno`). Both commits succeed, leaving 0 doctors on duty (violating `minOnDuty = 1`).
- **`REPEATABLE READ`:** Each transaction sees two doctors in its own snapshot and updates a different row.
- **`SERIALIZABLE`:** We observed `SIReadLock` and a `40001` at Bruno’s commit. Other schedules can fail earlier or on a different connection.
- **Shift lock:** All writers lock the same row in `shifts` before reading the roster in a separate `READ COMMITTED` statement.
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

## Reproducing the article

In this directory, compare the same shift with a delay of 0 and 5 ms after reading the roster.

```bash
npm test
npm run benchmark -- 30 30 30 0 1 1
npm run benchmark -- 30 30 30 5 1 1
```

Arguments are rounds, workers, doctors per shift, simulated delay in ms, shifts and warm pool (1 or 0). Each worker targets a distinct doctor. Keep 30 doctors fixed and vary workers from 2 to 30.

The terminal chart compares p95. JSON includes all-request percentiles, burst throughput, refusals, failures, retries and scheduled backoff. Technical failures or anomalies set exit code 1. See [local measurements](docs/benchmark.json) and the ADR below. The two-worker playground demo deliberately waits to inspect locks. Use the benchmark for timing.

## Architecture & Documentation

- **Timeline Diagram:** [`docs/write-skew-timeline.drawio`](./docs/write-skew-timeline.drawio)
- **Decision Matrix (ADR-002):** [`../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md`](../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md)
