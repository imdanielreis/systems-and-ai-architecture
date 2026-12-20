[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 03 - Níveis de Isolamento e Write Skew

Laboratório prático em Node.js (`pg`) para reproduzir a anomalia de **Write Skew** no PostgreSQL em diferentes níveis de isolamento e comparar duas formas de proteção: `SERIALIZABLE` (SSI / `SQLSTATE 40001`) e lock pessimista (`SELECT ... FOR UPDATE`).

Use um banco de laboratório com permissão para criar schemas. Cada execução cria um schema exclusivo e o remove ao terminar.

## Por onde começar no código

Em [leave-by-isolation.js](./model/leave-by-isolation.js), acompanhe a saída de um médico do `BEGIN` até o `COMMIT` ou `ROLLBACK`. Nos três níveis de isolamento, o que muda no código é o `BEGIN`. As pausas em `afterRead` e `beforeCommit` permitem que o laboratório controle a ordem das duas sessões.

Agora compare [lock nos médicos](./model/lock-professionals.js) com [lock no turno](./model/lock-shift.js). Em qual tabela está o `FOR UPDATE`? Em que momento a segunda conexão consegue consultar quem ainda está de plantão?

## Como ler o grafo no playground

As setas roxas tracejadas mostram as dependências de leitura e escrita. As azuis contínuas mostram as esperas por lock. Confira a legenda antes de comparar as duas execuções.

Com 2 médicos e mínimo de 1, rode o `REPEATABLE READ`. Ana leu a linha que Bruno tentou alterar e Bruno leu a que Ana tentou alterar. Dá pra ter um ciclo sem ninguém esperando pelo outro? O laboratório reconstrói as setas com os IDs lidos e as alterações antes do primeiro commit. No `SERIALIZABLE`, compare esse mesmo ciclo com o desfecho depois do retry.

Agora trave os médicos ou o turno. O que a seta representa agora? Aqui ela vai de quem está esperando pra quem bloqueia, conforme a amostra do PostgreSQL. Com mais de 2 workers, o playground mostra o grafo nas duas estratégias de lock. Uma espera curta pode escapar da coleta.

## Cenários Comparados

- **`READ COMMITTED`:** Cada query lê o snapshot mais recente commitado. As duas transações veem 2 médicos de plantão e atualizam linhas **diferentes** (`Ana` e `Bruno`). Sem conflito direto na mesma linha, ambos os commits passam e o turno fica com 0 médicos (violando `minOnDuty = 1`).
- **`REPEATABLE READ`:** Cada transação usa seu próprio snapshot. As duas veem 2 médicos e alteram linhas diferentes.
- **`SERIALIZABLE`:** No cenário clássico, observamos `SIReadLock` e `40001` no commit de Bruno. O erro pode ocorrer antes e em outra conexão.
- **Lock no turno:** Todos travam a mesma linha em `shifts` antes de consultar os médicos numa segunda instrução em `READ COMMITTED`.
- **`READ COMMITTED + SELECT ... FOR UPDATE`:** Trava as linhas ativas em ordem determinística (`ORDER BY id`). `conn2` espera o `COMMIT` de `conn1`, reavalia a query com apenas 1 médico ativo e recusa a saída pela regra de negócio, sem erro `40001`.

## Como Executar

### Opção 1: Playground Interativo (Recomendado)

1. Na raiz do repositório, suba o banco de dados, instale as dependências e inicie o playground:

   ```bash
   docker compose up -d
   npm install
   npm run playground
   ```

2. Acesse [http://localhost:3000](http://localhost:3000) e selecione **`03 · Níveis de Isolamento e Write Skew`** (`03-isolation-and-write-skew`).

### Opção 2: CLI

1. Na raiz do repositório, suba o banco:

   ```bash
   docker compose up -d
   ```

2. Na pasta deste experimento, instale as dependências e rode todos os cenários em sequência com tabela comparativa final:

   ```bash
   npm install
   npm run dev
   ```

## Reproduzindo o artigo

Na pasta do lab, compare o mesmo plantão com 0 e 5 ms de pausa após a leitura.

```bash
npm test
npm run benchmark -- 30 30 30 0 1 1
npm run benchmark -- 30 30 30 5 1 1
```

Os argumentos são rodadas, workers, médicos por turno, tempo simulado em ms, turnos e pool aquecido (1 ou 0). Cada worker tenta tirar um médico diferente. Para variar a contenção, mantenha 30 médicos e teste 2, 10 e 30 workers.

O gráfico no terminal compara o p95. O JSON inclui os percentis de todos os pedidos, vazão durante as rajadas, recusas, falhas, retries e backoff sorteado. O processo sai com código 1 em caso de falha técnica ou anomalia. Confira as [medições locais](docs/benchmark.json) e o ADR abaixo. No playground, 2 workers acionam a demonstração com espera para observar os locks. Use o benchmark para comparar tempos.

## Diagrama e Decisão Arquitetural

- **Diagrama de linhas do tempo:** [`docs/write-skew-timeline.drawio`](./docs/write-skew-timeline.drawio)
- **Matriz de decisão (ADR-002):** [`../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md`](../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md)
