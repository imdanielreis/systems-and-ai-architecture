[🇺🇸 English](./README.md) | [🇧🇷 Português](./README.pt-BR.md)

# 02 - Lock Pessimista vs. Otimista vs. Update Atômico

Laboratório prático em Node.js (`pg`) para comparar estratégias de controle de concorrência em saques simultâneos na mesma conta bancária, medindo latência, retries e integridade financeira.

## Estratégias Comparadas

- **Sem Lock (`none`):** Demonstra a condição de corrida (*Lost Update*) quando múltiplas transações leem o mesmo saldo simultaneamente e sobrescrevem umas às outras.
- **Lock Pessimista (`pessimistic`):** Serializa o acesso com `SELECT ... FOR UPDATE`, evitando anomalias ao custo de bloqueio em nível de linha.
- **Lock Otimista (`optimistic`):** Utiliza coluna `version` com *compare-and-swap* (`WHERE id = $2 AND version = $3`) e retentativas em caso de conflito.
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
