# 02 · Event-driven resilience

**Status: in progress.** This folder is a placeholder.

Planned lab: transactional outbox, Kafka, circuit breakers, dead-letter queues, and OpenTelemetry — focused on the case the lock series leaves open: the connection drops at `COMMIT` and the client does not know whether the Pix landed.

There is no runnable experiment here yet. Use [`00-concurrency-and-locks`](../00-concurrency-and-locks/README.md) and [`01-distributed-systems-benchmark/raft`](../01-distributed-systems-benchmark/raft/README.md) until this module ships.
