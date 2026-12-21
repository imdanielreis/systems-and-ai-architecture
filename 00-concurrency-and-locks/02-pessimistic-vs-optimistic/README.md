[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 02 - Pessimistic vs. Optimistic vs. Atomic Locking

Hands-on laboratory built with Node.js (`pg`) to compare concurrency control strategies under simultaneous bank withdrawals on the same account, measuring throughput, retries, and data integrity.

## Reproducing the article

Run `npm run dev -- --article` here to try all four strategies with a starting balance of 1,000, 50 requests for 50 each and a 50 ms delay. Timing ends with the last request even if monitoring is still running. Times, retries and the unprotected balance can vary.

With enough money for 20 withdrawals, check both approvals and the remaining balance. With no technical failures, each protected model should yield 20 approvals, 30 refusals, a zero balance and version 21. For [unprotected withdrawals](./models/no-lock.js), did the balance fall by 50 for every approval?

The delay only makes overlapping reads more likely. To force the lost update, hold every write until every read has finished:

```bash
npm run dev -- --strategy=none --article --sync
```

All 50 requests are approved and the balance drops once, to 950. The barrier applies only to `none`. The pool needs one connection per worker, because each transaction stays open until the last read. If a worker fails before the barrier opens or the reads take longer than 10 seconds, the simulation cancels the barrier and rolls back pending withdrawals.

Use a lab database with permission to create schemas. Each run creates `accounts` in its own schema and drops the schema when it finishes. Integration tests (`npm test`) also use isolated schemas.

## Where to start in the code

Start with [no lock](./models/no-lock.js). What can happen between the read and the write? Compare [pessimistic locking](./models/pessimistic.js) with [optimistic locking](./models/optimistic.js). Finally, find the balance check in the [atomic update](./models/atomic.js).

## Reading the graph in the playground

Solid blue arrows point to blockers. Up to eight sessions fit in one drawing. For larger queues, select a waiting session to inspect its blockers.

Try 15 pessimistic withdrawals with a 100 ms delay. Select a waiting session to inspect its blockers. The list shows the other waits from the same sample. Each T identifies a connection by PID. An optimistic version conflict alone creates no arrow. The graph shows waits captured by PostgreSQL.

Is worker #2 the same as T2? Compare the PIDs. A worker represents a withdrawal request. T identifies a connection, which can change between attempts. If a request times out, check the balance against the approved withdrawals. The playground reports a contention error even when the balance is correct. An anomaly means the result differs from the expected state.

## Strategies Compared

- **No Lock (`none`):** Demonstrates the _Lost Update_ race condition when multiple transactions read the same balance concurrently and overwrite each other.
- **Pessimistic Locking (`pessimistic`):** Serializes access with `SELECT ... FOR UPDATE`. The debit is `balance = balance - $1` on the row already locked.
- **Optimistic Locking (`optimistic`):** Uses a `version` column with compare-and-swap (`WHERE id = $2 AND version = $3 AND balance >= $1`). The subtraction also stays in SQL (`balance = balance - $1`), and a changed version retries.
- **Atomic Update (`atomic`):** Executes a single-statement conditional update (`UPDATE accounts SET balance = balance - $1, version = version + 1 WHERE id = $2 AND balance >= $1`).

## How to Run

### Option 1: Interactive Playground (Recommended)

1. From the repository root, start the database infrastructure, install dependencies, and launch the playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Open [http://localhost:3000](http://localhost:3000) and select **`02 · Saques Concorrentes: Sem Lock vs. Pessimista vs. Otimista vs. Atômico`** (`02-pessimistic-vs-optimistic`). You can test each strategy and adjust `initialBalance`, `withdrawAmount`, `workers`, and `thinkTimeMs`.

### Option 2: CLI

1. From the repository root, start the database infrastructure:

   ```bash
   docker compose up -d
   ```

2. Inside this experiment directory, install dependencies and run the script or benchmark:

   ```bash
   npm install
   npm run dev
   # or run the full strategy benchmark:
   npm run benchmark
   ```

### Reading the benchmark

Run `npm run benchmark -- --rounds=5` for one warm-up and five measured rounds. Each round opens a pool of 20 connections. Every strategy receives the same account sequence per worker. Scheduling varies between runs.

The pessimistic transaction sets a local 3 s lock timeout. Optimistic updates allow one initial attempt and up to 100 retries. The benchmark also tests randomized backoff starting at 0–2 ms and doubling the upper bound up to 50 ms. The playground and article command keep immediate retries.

Read `falhas` alongside `saldoIntegro`. Balances and versions can match successful debits even when some requests exhaust their retries. See [ADR-001](../../05-architecture-rfcs-adrs/ADR-001-concurrency-control-account-balances.md) for the measurements and decision.
