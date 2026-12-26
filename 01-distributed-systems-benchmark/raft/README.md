# Raft · Five bank counters and one balance
> English · [Português (Brasil)](./README.pt-BR.md)

You have R$100. Just as the network splits, one teller receives an R$80 withdrawal request and another receives one for R$50. **Which teller can issue a receipt?**

Each of five counters holds a replica of the same ledger. You control the clock, cut the network and follow individual messages. The example borrows its setting from Pix, Brazil’s instant payment system. It models consensus inside one bank. The actual Pix infrastructure is outside its scope.

## Start the playground

With Node.js and npm installed, run these commands from the repository root.

```bash
npm ci
npm run playground
```

Open [the Raft lab](http://localhost:3000/#raft). Adjust the port if you set `PLAYGROUND_PORT`. The simulation runs in your browser, even with Docker and PostgreSQL offline. The controls use Portuguese labels.

Press **Play** to run the clock. Use **+1 tick** and **-1 tick** to replay a message, **↺** to reset the scenario, and click a counter to take it offline or bring it back.

## Start with a network split

1. Select **3. Partição 2|3** (partition). All five replicas start with R$100. Advance until N3 becomes leader in term 2. N1 still believes it leads term 1.
2. Select **Sacar** (withdraw), choose N3 and submit R$80. Advance until the balance reaches R$20. Send a second withdrawal for R$50 to N1. Look for the asterisk next to the entry.
3. Before reconnecting the network, open **Ver extrato** (view statement). Query N1 using **Local**, then **ReadIndex**. Advance the clock between requests.

| Observation | Explanation |
| --- | --- |
| N3 confirms the R$80 withdrawal | N3, N4 and N5 form a majority. They elect N3 and replicate the new entry to three nodes. |
| N1’s withdrawal stays pending | N1 can only reach N2. Two copies fall short of a majority. |
| Local returns R$100 | N1 has yet to receive the committed withdrawal. |
| ReadIndex reports unavailability | N1 cannot confirm its leadership with a majority. |

Click **Curar rede** (heal network) without switching tabs. Advance until all five balances reach **R$20**. Step back to find when the R$80 entry replaces the uncommitted R$50 entry. The **4. Cura** tab loads a separate preset for replaying recovery.

## Two more questions to try

- **Where did the fifth vote go?** In **1. Eleição** (election), enable **Split Vote**. N5 becomes a candidate before the other requests arrive and votes for itself. The tally is 2–2–1. Advance to the next election.
- **Can the log contain a rejected withdrawal?** In **2. Replicação** (replication), use **Depositar** to deposit R$100 on N1. Withdraw R$80 twice, advancing until each operation finishes. The replicas agree on the order of both requests. When they apply the second, each finds only R$20 and rejects it.

## Follow the code

Start with [index.js](./index.js), which mounts the interface. In [raft-simulator.js](./raft-simulator.js), follow `dispatch` for commands, `tick` for time and `evaluateLedger` for balances. The `checkInvariants` function drives the **Invariante: OK** badge. You may see two leaders in different terms. Two leaders in the same term would violate election safety.

The [manifest](./lab.manifest.js) lists the files served by the playground, including the [stylesheet](./raft-simulator.css). The engine and CSS are copies of the blog assets. When changing either, check the other copy too.
