[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 03 - Níveis de Isolamento e Write Skew

Laboratório prático em Node.js (`pg`) para reproduzir a anomalia de **Write Skew** no PostgreSQL em diferentes níveis de isolamento e comparar duas formas de proteção: `SERIALIZABLE` (SSI / `SQLSTATE 40001`) e lock pessimista (`SELECT ... FOR UPDATE`).

Use um banco de laboratório. A execução recria as tabelas `shifts` e `professionals`.

## Cenários Comparados

- **`READ COMMITTED`:** Cada query lê o snapshot mais recente commitado. As duas transações veem 2 médicos de plantão e atualizam linhas **diferentes** (`Ana` e `Bruno`). Sem conflito direto na mesma linha, ambos os commits passam e o turno fica com 0 médicos (violando `minOnDuty = 1`).
- **`REPEATABLE READ` (Snapshot Isolation):** As duas transações operam sobre o mesmo snapshot congelado, mas o PostgreSQL só detecta conflitos de escrita na **mesma** linha. Atualizações disjuntas continuam gerando Write Skew.
- **`SERIALIZABLE` (SSI):** Registra predicate locks (`SIReadLock`, visíveis em `pg_locks` antes do `COMMIT` ao incluir `'page'` no filtro de `locktype`). No `COMMIT` de `conn2`, o PostgreSQL detecta a dependência cruzada leitura→escrita e aborta a transação com `SQLSTATE 40001`.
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

## Resultado Medido sob Contenção (30 Workers Simultâneos)

No benchmark do Lab 03 (`workers = 30`, `minOnDuty = 1`, `holdMs = 0`):

- **`READ COMMITTED + SELECT ... FOR UPDATE`:** `p95 = 56 ms` (fila ordenada dentro do PostgreSQL; cada worker executa uma única vez, sem trabalho descartado).
- **`SERIALIZABLE` (SSI + retry `40001`):** `p95 = 142 ms` (~2,5x maior na cauda por conta dos aborts `40001`, trabalho descartado e backoff com jitter).

## Diagrama e Decisão Arquitetural

- **Diagrama de linhas do tempo:** [`docs/write-skew-timeline.drawio`](./docs/write-skew-timeline.drawio)
- **Matriz de decisão (ADR-002):** [`../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md`](../../05-architecture-rfcs-adrs/ADR-002-write-skew-and-isolation-levels.md)
