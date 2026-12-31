# Rate limiter · in progress

> English · this folder has no Portuguese guide yet.

In-memory **token bucket** and **sliding-window log**, a Fastify hook, and unit tests. This is not a playground lab and it is not a Redis + Lua limiter.

```bash
cd 01-distributed-systems-benchmark/rate-limiter
npm ci
npm test
npm run dev
```

The demo server listens on port 3000. `/`, `/health`, `/ready`, and `/metrics` share the same limiter.

**Not here yet:** distributed coordination, persistence, p95/p99 measurements, or an article. The root README lists this module as in progress on purpose.
