# Raft · Os cinco balcões do Pix
> Português (Brasil) · [English](./README.md)

Você tem R$ 100. A rede cai bem na hora em que um balcão recebe um saque de R$ 80 e outro recebe um de R$ 50. **Qual deles pode entregar o comprovante?**

Neste simulador, cinco balcões guardam cópias do mesmo extrato. Você controla o relógio, corta a rede e acompanha cada mensagem. É um modelo didático de consenso entre réplicas de um banco, sem compromisso com a arquitetura real do Pix.

## Suba o playground

Com Node.js e npm instalados, rode na raiz do repositório.

```bash
npm ci
npm run playground
```

Abra [Os cinco balcões do Pix](http://localhost:3000/#raft). Se definiu `PLAYGROUND_PORT`, ajuste a porta. O simulador roda no navegador. Pode deixar o Docker e o PostgreSQL de folga.

**Play** deixa o relógio correr. Use **+1 tick** e **-1 tick** para rever uma mensagem, **↺** para reiniciar o cenário e um clique no balcão para desligar ou religar o nó.

## Comece pelo cabo cortado

1. Abra **3. Partição 2|3**. Os cinco balcões começam com R$ 100. Avance até N3 virar líder no mandato 2. N1 ainda usa o crachá do mandato 1.
2. Em **Sacar**, escolha N3 e envie R$ 80. Avance até o saldo chegar a R$ 20. Repita com R$ 50 em N1. Repare no asterisco ao lado do lançamento.
3. Antes de religar a rede, abra **Ver extrato**. Consulte N1 em **Local** e depois em **ReadIndex**. Avance alguns ticks entre os pedidos.

| O que apareceu? | Por quê? |
| --- | --- |
| N3 confirmou R$ 80 | N3, N4 e N5 elegeram o líder e gravaram o saque nas três cópias necessárias. |
| O saque de N1 ficou em rascunho | N1 só alcança N2. As duas cópias não bastam. |
| Local mostrou R$ 100 | N1 ainda não recebeu o saque confirmado pelo outro lado. |
| ReadIndex ficou indisponível | N1 não conseguiu confirmar a liderança com a maioria. |

Agora clique em **Curar rede** sem trocar de aba. Avance até os cinco saldos chegarem a **R$ 20**. Volte um tick de cada vez e procure o momento em que a entrada de R$ 80 substitui o rascunho de R$ 50. A aba **4. Cura** abre um cenário pronto para repetir essa parte.

## Mais duas perguntas pra testar

- **Pra onde foi o quinto voto?** Em **1. Eleição**, ligue **Split Vote**. N5 se candidata antes de receber os pedidos dos colegas e vota em si mesmo. A conta fecha em 2 × 2 × 1. Avance até a próxima eleição.
- **Um saque recusado pode estar no log?** Em **2. Replicação**, deposite R$ 100 em N1 e faça dois saques de R$ 80, avançando até cada operação terminar. Os balcões concordam sobre a ordem dos dois pedidos. Ao aplicar o segundo, todos encontram só R$ 20 e recusam o saque.

## Por dentro do simulador

Comece em [index.js](./index.js), que monta a interface no playground. Em [raft-simulator.js](./raft-simulator.js), siga `dispatch` para os comandos, `tick` para o relógio e `evaluateLedger` para o saldo. A função `checkInvariants` alimenta o indicador **Invariante: OK**. Dois líderes em mandatos diferentes podem aparecer na tela. Dois líderes no mesmo mandato violariam a regra de eleição.

O [manifesto](./lab.manifest.js) lista os arquivos servidos pelo playground, incluindo o [CSS](./raft-simulator.css). O motor e o CSS são cópias dos arquivos do blog. Ao atualizar um deles, confira também a outra versão.
