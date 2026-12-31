# In-memory rate limiter

[Português](README.pt-BR.md) · [Measurements](docs/benchmarks/all.json)

From the repository root, run `npm ci` and `npm run playground` on Node 22.24.0. Open the [playground](http://localhost:3000/#rate-limiter) to compare Token Bucket, Sliding Window Log and Sliding Window Counter. The elevator scenarios use a simulated clock. No database is required.

From this folder run `npm ci`, `npm test`, then `npm run benchmark`. Select a workload with `npm run benchmark -- --scenario=accuracy`. Other groups include throughput, memory and boundary-burst. Results overwrite the matching file in docs/benchmarks. Six rounds use separate processes and rotate algorithm order. Throughput and latency use separate runs of 100,000 decisions after 10,000 warm-up calls. Percentiles are in microseconds. Memory uses 5,000 live keys and 100 calls per key with forced GC.

Stop the playground before running `npm run dev` as both use port 3000. The Fastify demo limits / by IP using the Counter. /health, /ready and /metrics bypass the limiter. Instances do not share state.
