[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 03 - Níveis de Isolamento e Write Skew

Laboratório prático em Node.js (`pg`) para reproduzir a anomalia de **Write Skew** no PostgreSQL em diferentes níveis de isolamento e comparar duas formas de proteção: `SERIALIZABLE` (SSI / `SQLSTATE 40001`) e lock pessimista (`SELECT ... FOR UPDATE`).

Use um banco de laboratório com permissão para criar schemas. Cada execução cria um schema exclusivo e o remove ao terminar.

## Cenários Comparados

- **`READ COMMITTED`:** Cada query lê o snapshot mais recente commitado. As duas transações veem 2 médicos de plantão e atualizam linhas **diferentes** (`Ana` e `Bruno`). Sem conflito direto na mesma linha, ambos os commits passam e o turno fica com 0 médicos (violando `minOnDuty = 1`).
- **`REPEATABLE READ`:** Cada transação usa seu próprio snapshot. As duas veem 2 médicos e alteram linhas diferentes.
- **`SERIALIZABLE`:** No cenário clássico, observamos `SIReadLock` e `40001` no commit de Bruno. O erro pode ocorrer antes e em outra conexão.
- **Lock no turno:** Todos travam a mesma linha em `shifts` antes de consultar os médicos numa segunda instrução em `READ COMMITTED`.
- **`READ COMMITTED + SELECT ... FOR UPDATE`:** Trava as linhas ativas em ordem determinística (`ORDER BY id`). `conn2` espera o `COMMIT` de `conn1`, reavalia a query com apenas 1 médico ativo e recusa a saída pela regra de negócio, sem erro `40001`.

## Estrutura dos Módulos

- `model/isolation-levels.js`: constantes dos níveis de isolamento suportados.
- `model/async-helpers.js`: utilitários de sincronização (`createSignal`, `sleep`).
- `model/shift-repository.js`: queries SQL de `shifts` e `professionals`.
- `model/write-skew-scenario.js`: runner parametrizado de Write Skew com inspeção de `SIReadLock` em `pg_locks`.
- `model/pessimistic-lock-scenario.js`: runner com `SELECT ... FOR UPDATE` e captura de `pg_blocking_pids`.
- `model/postgres-account.js`: facade que expõe a API pública para `index.js` e `lab.manifest.js`.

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

## Testes e benchmark

Na pasta do lab, execute `npm test` e `npm run benchmark -- 30 30 30 0 1 1`. Os argumentos são rodadas, workers, médicos por turno, tempo simulado em ms, turnos e pool aquecido (1 ou 0). Cada worker tenta tirar um médico diferente. Para variar a contenção, mantenha 30 médicos e teste 2, 10 e 30 workers.

O gráfico no terminal compara o p95. O JSON inclui os percentis de todos os pedidos, vazão durante as rajadas, recusas, falhas, retries e backoff sorteado. O processo sai com código 1 em caso de falha técnica ou anomalia. Confira as [medições locais](docs/benchmark.json) e o ADR abaixo. No playground, 2 workers acionam a demonstração com espera para observar os locks. Use o benchmark para comparar tempos.

## Diagrama e Decisão Arquitetural

- **Diagrama de linhas do tempo:** [`docs/write-skew-timeline.drawio`](./docs/write-skew-timeline.drawio)
- **Matriz de decisão (ADR-002):** [`../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md`](../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md)
