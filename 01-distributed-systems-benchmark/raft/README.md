# Raft · Os 5 balcões do Pix

Na raiz do repositório, rode `npm ci` e `npm run playground`. Abra
[Raft no playground](http://localhost:3000/#raft). Se você definiu
`PLAYGROUND_PORT`, ajuste a porta no link. O simulador roda no navegador,
sem Docker, PostgreSQL ou servidor do blog.

## Experimente

1. Em **Eleição**, avance com **+1 tick** até um candidato conseguir 3 votos.
   Ative **Split Vote** para acompanhar o empate de 2 × 2 × 1.
2. Em **Replicação**, deposite R$ 100 em N1. Espere confirmar e faça dois
   saques de R$ 80. O segundo deve ser recusado por falta de saldo.
3. Em **Partição 2|3**, espere N3 virar líder. Saque R$ 80 em N3 e R$ 50
   em N1. Avance até N3 mostrar R$ 20. N1 só consegue duas cópias.
4. Em **Ver extrato**, consulte N1 com **Local** e **ReadIndex**.
   Avance os ticks. Compare o saldo antigo com a indisponibilidade por falta de quórum.
5. Clique em **Curar rede** sem trocar de aba e avance até os cinco balcões
   exibirem R$ 20. Use **-1 tick** para rever a substituição do rascunho.

O arquivo `index.js` monta a interface e limpa os controles ao trocar de laboratório.
O motor e a visualização ficam em `raft-simulator.js`. Ele e `raft-simulator.css`
são cópias de `public/simulators/` do blog imdanielreis.dev.
