# 01 · Distributed systems

> English · [Português (Brasil)](./README.pt-BR.md)

Five replicas start with the same balance. The network splits into groups of two and three. Both sides receive a withdrawal request. Which side can confirm it?

## [Raft · Five bank counters and one balance](./raft/README.md)

The lab uses **Pix**, Brazil’s instant payment system, as a familiar example of a transfer. The simulation focuses on how replicas inside one bank agree on the order of operations.

| Try this | Watch for |
| --- | --- |
| Enable **Split Vote** in **Eleição** | Where does the fifth vote go in a 2–2–1 election? |
| Withdraw R$80 from N3 and R$50 from N1 in **Partição 2\|3** after N3 becomes leader | Which entry stays pending? |
| Query N1 with **Local** and **ReadIndex**, then click **Curar rede** | Why does one read return R$100 while the other fails? Watch all five balances converge to R$20. |

## Run the playground

From the repository root with Node.js and npm installed, run the following commands.

```bash
npm ci
npm run playground
```

Open [Raft in the playground](http://localhost:3000/#raft). The simulation runs in your browser without PostgreSQL or Docker. Follow the [interface](./raft/index.js) into the [simulation engine](./raft/raft-simulator.js) to see how each tick changes the replicas.

## Rate limiter

[Token Bucket, Sliding Window Log and Sliding Window Counter](rate-limiter/README.md) · [Playground](http://localhost:3000/#rate-limiter)

The in-memory simulation runs without PostgreSQL. The lab includes tests, elevator scenarios and measurements of throughput, heap and latency percentiles. Cross-replica coordination remains out of scope.
