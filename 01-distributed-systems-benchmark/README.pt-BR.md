# 01 · Sistemas distribuídos

> Português (Brasil) · [English](./README.md)

Cinco balcões começam com o mesmo saldo. O cabo de rede corta, dois ficam de um lado e três do outro. Chega um pedido de saque de cada lado. Quem pode confirmar?

## [Raft · Os cinco balcões do Pix](./raft/README.pt-BR.md)

A gente usa o Pix pra investigar como as réplicas de um mesmo banco chegam a um acordo sobre a ordem das operações.

| Experimente | O que observar |
| --- | --- |
| Ligue **Split Vote** em **Eleição** | Pra onde foi o quinto voto no empate de 2 × 2 × 1? |
| Em **Partição 2\|3**, espere N3 virar líder e saque R$ 80 em N3 e R$ 50 em N1 | Qual lançamento ficou em rascunho? |
| Consulte N1 com **Local** e **ReadIndex** e depois clique em **Curar rede** | Por que uma consulta mostra R$ 100 e a outra falha? Acompanhe os cinco saldos até chegarem a R$ 20. |

## Suba o playground

Com Node.js e npm instalados, rode na raiz do repositório.

```bash
npm ci
npm run playground
```

Abra [Raft no playground](http://localhost:3000/#raft). O simulador roda no navegador, sem PostgreSQL ou Docker. Comece pela [interface](./raft/index.js) e siga até o [motor da simulação](./raft/raft-simulator.js) pra ver o que muda a cada tick.

## Rate limiter

[Token Bucket, Sliding Window Log e Sliding Window Counter](rate-limiter/README.pt-BR.md) · [Playground](http://localhost:3000/#rate-limiter)

A simulação em memória dispensa PostgreSQL. Consulte os testes, os cenários do elevador e as medições de vazão, heap e percentis. A coordenação entre réplicas ainda está fora do laboratório.
