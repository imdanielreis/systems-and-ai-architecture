# 00 · Concurrency and locks

> English · [Português (Brasil)](./README.pt-BR.md)

Pick a question and predict the outcome. Open the lab guide, run the scenario and compare the result with your prediction.

| Lab | Question | Start in the code |
| --- | --- | --- |
| [01](./01-lock-compatibility/README.md) | Why does one `INSERT` wait while another goes through? | [insert-keys](./01-lock-compatibility/models/insert-keys.js), [update-row](./01-lock-compatibility/models/update-row.js) |
| [02](./02-pessimistic-vs-optimistic/README.md) | Both withdrawals were approved. Why did the balance change only once? | [no-lock](./02-pessimistic-vs-optimistic/models/no-lock.js), [pessimistic](./02-pessimistic-vs-optimistic/models/pessimistic.js), [optimistic](./02-pessimistic-vs-optimistic/models/optimistic.js), [atomic](./02-pessimistic-vs-optimistic/models/atomic.js) |
| [03](./03-isolation-and-write-skew/README.md) | Each doctor updated a different row. How did the shift end up with nobody on call? | [leave-by-isolation](./03-isolation-and-write-skew/model/leave-by-isolation.js), [lock-professionals](./03-isolation-and-write-skew/model/lock-professionals.js), [lock-shift](./03-isolation-and-write-skew/model/lock-shift.js) |
| [04](./04-deadlock/README.md) | Both senders have enough money. Why does PostgreSQL abort one transfer? | [basic](./04-deadlock/models/basic.js), [conditional](./04-deadlock/models/conditional.js), [separate](./04-deadlock/models/separate.js), [single](./04-deadlock/models/single.js) |

The [Database class](./infra/database.js) opens connections and creates pools. Use a test database with permission to create schemas. Each run creates and drops its own schema. You can run labs 01 and 02 at the same time because each has its own `accounts` table. See [AccountsDatabase](./infra/accounts-database.js) for the implementation.

## Check the articles against recorded results

From `00-concurrency-and-locks`, run `node --test consistency.test.js` after installing the lab dependencies. The suite checks local links, playground scenarios and ADR tables against saved measurements. It also checks arrow directions in Mermaid diagrams and the playground legend. PostgreSQL can stay offline.

If you have a local copy of the blog, set `BLOG_DIR` to its root. Otherwise the suite skips tests that read the posts.

```bash
BLOG_DIR=/path/to/imdanielreis.dev node --test consistency.test.js
```

To collect fresh results, start PostgreSQL and run `npm test` in each lab. Timings can vary. In protected scenarios, balances should match approved transactions and the shift should retain the required number of doctors.
