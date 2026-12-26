# 04 · PostgreSQL deadlocks
> English · [Português (Brasil)](./README.pt-BR.md)

Alice sends money to Bruno using **Pix**, Brazil’s instant payment system. At the same time, Bruno sends money to Alice. Each transfer locks the sender’s account and needs the other account to finish. **Who releases the first lock?**

The [companion article in Portuguese](https://imdanielreis.dev/blog/deadlocks-lock-ordering-explained/) follows the two transfers. In this lab you create the cycle in PostgreSQL, change the lock order and check which transfers actually committed.

## See the cycle in the playground

Use Node.js 22 or later, npm and Docker Compose v2. From the repository root, check that `.env.development` points to a test database. Review `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`. The database role needs permission to create schemas. Each run creates a unique schema and drops it on normal exit.

```bash
npm ci
docker compose up -d --wait postgres
npm run playground
```

Open [Deadlocks e ordenação de locks](http://localhost:3000/#04-deadlock). Adjust the port if you set `PLAYGROUND_PORT`. In **Experimento**, run **1A**, **1B** and **1C** in sequence. Keep the other parameters fixed.

| Scenario | What changes | [Recorded run](./docs/scenarios.log) |
| --- | --- | --- |
| 1A | Each transfer locks the sender first | 1 deadlock, 1 retry and 2 commits in 1,301 ms |
| 1B | Both start with the lower account ID | 2 commits in 209 ms with no deadlock |
| 1C | Same inversion as 1A, retries disabled | 1 commit and 1 request marked `DEADLOCK_EXHAUSTED` |

**Why did 1C report OK?** The experiment expected one request to fail. Check `statuses` for individual outcomes and `reconciled` to see whether the balances match committed transfers. The times above come from `totalTimeMs` in one run. The article used another run that took 1,303 ms and 253 ms for 1A and 1B.

Next, run **5A**. Pick a snapshot with three waiting sessions. Follow each solid arrow from the waiter to its blocker. Alice and Bruno form the red cycle. Karla’s arrow stays blue. She is waiting, but neither transfer in the cycle needs a lock she holds. Compare the lock table for that same snapshot.

## Run from the terminal

Leave PostgreSQL running and open a second terminal at the repository root. The first `dev` command runs just the initial trio. The last runs all 18 scenarios.

```bash
cd 00-concurrency-and-locks/04-deadlock
npm ci
npm run dev -- 1A 1B 1C
npm test
npm run dev
```

Each account starts with R$100. Worker inputs and reconciliation use integer cents.

## Choose another experiment

| Scenarios | Question |
| --- | --- |
| 1A / 1B / 1C | What changes when opposing transfers retry, acquire locks in order or do neither? |
| 2A / 2B / 2C | How do ordering and retries affect five transfers using conditional updates? |
| 3A / 3B | What happens between two separate `SELECT FOR UPDATE` statements? |
| 4A / 4B | After one ordered read, who validates the balance, the application or a database `CHECK`? |
| 4C / 4D | Send R$150 from an account holding R$100. Compare `23514` with `INSUFFICIENT_FUNDS`. |
| 5A / 5B | How does a third waiter outside a cycle differ from two independent pairs? |
| 6A / 6B | Which fires first with a 300 ms or 4,000 ms lock timeout and a 1 s deadlock timeout? |
| 7A / 7B | Compare eight transfers across 16 accounts with one hot account or disjoint pairs. |

The suite assumes PostgreSQL 16 with `deadlock_timeout = 1s`. A barrier synchronizes first attempts for inverted pairs and the independent pairs in 5B. Under contention, scheduling can affect which transfers find sufficient funds. The monitor samples every 100 ms by default. `peakWaitMs` is the longest individual wait observed in a sample.

`OK` means the expected behavior occurred, including any intentional failure. `INCONCLUSIVE` means evidence was missing. `FAILED` signals an unexpected outcome or an integrity violation. The last two set exit code 1.

## Follow the code

Start with the [two updates](./models/basic.js) and compare the account IDs in [1A and 1B](./models/scenarios.js). The lock order changes while the sender and receiver stay the same. In 1A the barrier waits for both transfers to acquire their first lock. In 1B they need the same first lock, so that barrier would keep the first transfer waiting forever.

Inspect the predicate in the [conditional update](./models/conditional.js). Compare [two reads](./models/separate.js) with [one ordered read](./models/single.js). When does each transaction hold both locks? Follow [runWithRetry](./models/retry-helper.js) to see how a `40P01` deadlock triggers a retry of the entire transaction. The [batch runner](./models/postgres-account.js) coordinates sessions and the observer.

The [original log](./deadlock-evidence.log) calls 2C a direct update. Today 2C uses an unordered conditional update without retries. Abort counts can vary.

## Benchmark

From the deadlock lab directory, run the following command.

```bash
npm run --silent benchmark -- 30 5 3 100 5 0 > results.json
```

The arguments are rounds, workers (1–50), accounts (2–1,000), simulated delay in milliseconds, maximum retries and monitoring (0 or 1). Five workers and three accounts replay the original five transfers. Other combinations use R$1 transfers that alternate direction across successive pairs. Keep the worker and account counts fixed to compare strategies on the same workload.

The benchmark warms connections, discards the first round for each strategy and rotates five variants. Latency includes retries and backoff. Throughput divides commits by cumulative batch duration, excluding account setup. Lock sampling defaults to off to reduce interference. With zero retries, a technical failure can produce exit code 1 even when the JSON file is written.

- [Original suite before refactoring](deadlock-evidence.log)
- [All 18 scenarios and the 5A graph](docs/scenarios.log)
- [30-round benchmark](docs/benchmark.json)
- [ADR-003](../../05-architecture-rfcs-adrs/ADR-003-deadlocks-and-lock-ordering-in-postgresql.md)
