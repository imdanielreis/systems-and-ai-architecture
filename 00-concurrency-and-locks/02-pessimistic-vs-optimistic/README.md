[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 02 - Pessimistic vs. Optimistic vs. Atomic Locking

Hands-on laboratory built with Node.js (`pg`) to compare concurrency control strategies under simultaneous bank withdrawals on the same account, measuring throughput, retries, and data integrity.

## Strategies Compared

- **No Lock (`none`):** Demonstrates the *Lost Update* race condition when multiple transactions read the same balance concurrently and overwrite each other.
- **Pessimistic Locking (`pessimistic`):** Serializes access with `SELECT ... FOR UPDATE`, preventing anomalies at the cost of row-level blocking.
- **Optimistic Locking (`optimistic`):** Uses a `version` column with compare-and-swap (`WHERE id = $2 AND version = $3`) and retries on conflict.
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
