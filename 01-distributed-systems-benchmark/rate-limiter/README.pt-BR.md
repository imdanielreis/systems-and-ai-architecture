# Rate limiter em memória

[English](README.md) · [Resultados](docs/benchmarks/all.json)

Na raiz do projeto, use Node 22.24.0, execute `npm ci` e `npm run playground`. Abra o [simulador](http://localhost:3000/#rate-limiter). Escolha Crachá do Bruno ou compare as duas rajadas. As respostas HTTP da matriz são simuladas. O banco não é necessário.

Nesta pasta, execute `npm ci`, `npm test` e `npm run benchmark`. Para iniciar o Fastify, pare o playground e use `npm run dev`. Ambos usam a porta 3000. A rota / aplica o Counter por IP. /health, /ready e /metrics passam sem consumir cota. Cada instância guarda seu próprio estado.

## Como ler a medição

Use `npm run benchmark -- --scenario=memory` para uma carga específica. Também há throughput, boundary-burst e accuracy. Cada execução substitui o JSON com o mesmo nome em docs/benchmarks. O arquivo all.json contém as rodadas e os resumos.

Seis rodadas alternam a ordem dos algoritmos. Cada variante e carga usa um novo processo. O ensaio de tempo aquece 10 mil chamadas e usa duas passagens independentes de 100 mil operações, uma para vazão e outra para p50/p95/p99 em microssegundos. O cronômetro também tem custo. O limite é 100 por 1.000 ms simulados.

| Carga | Distribuição |
|---|---|
| cold-start | Uma chave nova por pedido |
| burst | Mil chaves em rodízio sem avançar o tempo |
| saturated | Mesmo rodízio após esgotar as cotas |
| steady-state | Vinte chaves e avanço de 1 ms por chamada |
| partial-expiration | Uma chave, pré-carga de 100 eventos espaçados por 10 ms, depois um pedido a cada 10 ms |
| idle-cleanup | A cada 500 novas chaves avançam duas janelas |
| high-cardinality | 50 mil chaves previamente criadas, duas visitas por chave |
| memory | Variação do heap após GC, 5 mil chaves com 100 eventos em 60 s, mantendo referência ao limitador |

Compare também as recusas. Em partial-expiration, o Counter recusou 1.000 de 100 mil pedidos e os outros aceitaram todos. A vazão sozinha não mede equivalência. O Log é a referência para janela estrita. O Bucket segue outra política.
