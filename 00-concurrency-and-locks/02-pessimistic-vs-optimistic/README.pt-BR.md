[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 02 - Lock Pessimista vs. Otimista vs. Update Atômico

Laboratório prático em Node.js (`pg`) para comparar estratégias de controle de concorrência em saques simultâneos na mesma conta bancária, medindo latência, retries e integridade financeira.

## Reproduzindo o artigo

Para repetir a configuração do artigo, rode `npm run dev -- --article` nesta pasta. Cada estratégia começa com R$ 1.000, 50 pedidos de R$ 50 e pausa de 50 ms. O tempo termina com o último pedido, mesmo se o monitor ainda estiver consultando os locks. Tempos, retries e saldo sem proteção podem variar.

Com saldo suficiente para 20 saques, confira quantos foram aprovados e quanto sobrou. Nos três modelos protegidos, se não houver falha técnica, espere 20 aprovações, 30 recusas, saldo zero e versão 21. No [saque sem lock](./models/no-lock.js), faça outra conta. O saldo caiu R$ 50 por saque aprovado?

A pausa só aumenta a chance de duas leituras se cruzarem. Para forçar o lost update, segure a gravação até todo mundo ter lido:

```bash
npm run dev -- --strategy=none --article --sync
```

Os 50 pedidos aprovam e o saldo cai uma única vez, para R$ 950. A barreira vale só para `none`. O pool precisa ter uma conexão por worker, porque cada transação fica aberta até a última leitura. Se um worker falhar antes de a barreira abrir ou as leituras demorarem mais de 10 segundos, a simulação cancela a barreira e desfaz os saques pendentes.

Use um banco de laboratório com permissão para criar schemas. Cada execução cria a tabela `accounts` no próprio schema e remove o schema ao terminar. Os testes (`npm test`) também rodam em schemas isolados.

## Por onde começar no código

Comece pelo [saque sem lock](./models/no-lock.js). Entre o `SELECT` e o `UPDATE`, o que impede outro saque de alterar o saldo? Compare com o [pessimista](./models/pessimistic.js) e o [otimista](./models/optimistic.js). Por último, abra o [update atômico](./models/atomic.js) e procure onde a regra de saldo é verificada.

## Como ler o grafo no playground

As setas azuis contínuas apontam pra quem bloqueia. Com até 8 sessões, dá pra ver a fila inteira. A partir de 9, escolha uma sessão pra ver seus bloqueadores.

Rode o pessimista com 15 saques e 100 ms de pausa. Escolha uma sessão na fila pra ver quem está segurando a vez dela. A lista mostra as outras esperas da mesma amostra. Cada T identifica uma conexão pelo PID. Se o otimista repetir uma tentativa porque a versão mudou, isso por si só não gera uma seta. O grafo de espera depende de um bloqueio observado na captura.

O worker #2 é o T2? Compare os PIDs. O worker representa o pedido de saque. O T identifica a conexão, que pode mudar entre tentativas. Se um saque estourar o tempo de espera, confira o saldo dos saques aprovados. O playground mostra erro por contenção mesmo quando a conta fecha. A anomalia aparece quando o resultado diverge do esperado.

## Estratégias Comparadas

- **Sem Lock (`none`):** Demonstra a condição de corrida (_Lost Update_) quando múltiplas transações leem o mesmo saldo simultaneamente e sobrescrevem umas às outras.
- **Lock Pessimista (`pessimistic`):** Serializa o acesso com `SELECT ... FOR UPDATE`. O débito é `balance = balance - $1` na linha já travada.
- **Lock Otimista (`optimistic`):** Utiliza coluna `version` com _compare-and-swap_ (`WHERE id = $2 AND version = $3 AND balance >= $1`). A conta também fica no SQL (`balance = balance - $1`), com retentativa se a versão mudou.
- **Update Atômico (`atomic`):** Executa atualização condicional em uma única instrução (`UPDATE accounts SET balance = balance - $1, version = version + 1 WHERE id = $2 AND balance >= $1`).

## Como Executar

### Opção 1: Playground Interativo (Recomendado)

1. Na raiz do repositório, suba o banco de dados, instale as dependências e inicie o playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Acesse [http://localhost:3000](http://localhost:3000) e selecione **`02 · Saques Concorrentes: Sem Lock vs. Pessimista vs. Otimista vs. Atômico`** (`02-pessimistic-vs-optimistic`). É possível testar cada estratégia e ajustar `initialBalance`, `withdrawAmount`, `workers` e `thinkTimeMs`.

### Opção 2: CLI

1. Na raiz do repositório, suba a infraestrutura do banco:

   ```bash
   docker compose up -d
   ```

2. Na pasta deste experimento, instale as dependências e execute o script ou o benchmark:

   ```bash
   npm install
   npm run dev
   # ou para rodar o benchmark comparativo completo:
   npm run benchmark
   ```

### Como ler o benchmark

Rode `npm run benchmark -- --rounds=5` para fazer um aquecimento e cinco rodadas. Cada rodada abre um pool de 20 conexões. As estratégias recebem a mesma sequência de contas por worker. A ordem em que os pedidos chegam ao banco varia.

O pessimista usa `lock_timeout` de 3 s na transação. O otimista permite uma tentativa inicial e até 100 novas tentativas. O benchmark também roda uma variante que espera de 0 a 2 ms no primeiro conflito e dobra o teto a cada conflito até 50 ms. O playground e o comando do artigo mantêm a tentativa imediata.

Confira `falhas` junto com `saldoIntegro`. O saldo e a versão podem bater com os saques aprovados mesmo se alguns pedidos esgotarem as tentativas. Veja os [resultados e a decisão no ADR-001](../../05-architecture-rfcs-adrs/ADR-001-concurrency-control-account-balances.md).
