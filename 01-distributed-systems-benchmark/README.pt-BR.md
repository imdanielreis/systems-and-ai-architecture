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

## Rate limiter · em construção

O código está em [`rate-limiter/`](./rate-limiter/). **Ainda não** entra no playground.

O que já existe:

- [Token bucket](./rate-limiter/infra/token-bucket.js) e [sliding-window log](./rate-limiter/infra/sliding-window-log.js) em memória
- [Hook](./rate-limiter/infra/http-adapter.js) do Fastify e um [servidor de demonstração](./rate-limiter/server/server.js)
- Testes (`npm test` nessa pasta)

O que ainda não tem: Redis + Lua, comparação distribuída, números de p95/p99 nem um roteiro de laboratório. Trate essa pasta como rascunho até essas peças existirem.
