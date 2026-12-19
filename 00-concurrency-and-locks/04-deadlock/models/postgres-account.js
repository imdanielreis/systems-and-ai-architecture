import database from "../infra/database-postgres.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createInitialAccounts() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance, name, version) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8), ($9, $10, $11, $12)",
      [1, 100, "Alice", 1, 2, 100, "Bruno", 1, 3, 100, "Karla", 1],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

async function resetBalance(client) {
  await client.query("UPDATE accounts SET balance = 100");
}

async function printAccounts(client, label = "Contas") {
  const { rows } = await client.query("SELECT * FROM accounts ORDER BY id");

  console.log(`${label}:`, rows);
}

async function pixTransfer() {
  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const conn3 = await database.getNewClient();
  const conn4 = await database.getNewClient();
  const conn5 = await database.getNewClient();
  const monitor = await database.getNewClient();

  await resetBalance(monitor);

  await printAccounts(monitor, "Início das contas");

  async function workers(
    client,
    fromClientId,
    toClientId,
    balance,
    { maxRetries = 0, baseDelayMs = 50, lockOrdering = false } = {},
  ) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await client.query("BEGIN");

        const ops = [
          { id: fromClientId, delta: -balance },
          { id: toClientId, delta: balance },
        ];

        if (lockOrdering) {
          ops.sort((a, b) => a.id - b.id);
        }

        await client.query(
          "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
          [ops[0].delta, ops[0].id],
        );

        await sleep(100);

        await client.query(
          "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
          [ops[1].delta, ops[1].id],
        );

        await client.query("COMMIT");
        return;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});

        const isDeadlock = error?.code === "40P01";
        const canRetry = isDeadlock && attempt < maxRetries;

        if (!canRetry) {
          if (isDeadlock) {
            console.error(
              `Deadlock (40P01) persistiu após ${maxRetries + 1} tentativa(s) (${fromClientId} -> ${toClientId})`,
            );
          }
          throw error;
        }

        const jitterMs = Math.floor(Math.random() * 40);
        const delayMs = baseDelayMs * 2 ** attempt + jitterMs;

        console.warn(
          `Deadlock (40P01) em ${fromClientId} -> ${toClientId}. Re-tentativa ${attempt + 1}/${maxRetries} em ${delayMs}ms`,
        );

        await sleep(delayMs);
      }
    }
  }

  try {
    const retryOptions = {
      maxRetries: 5,
      baseDelayMs: 50,
      lockOrdering: false,
    };

    await Promise.all([
      workers(conn2, 2, 1, 50, retryOptions),
      workers(conn1, 1, 2, 10, retryOptions),
    ]);

    await printAccounts(monitor, "Fim das contas");
  } finally {
    await Promise.allSettled([
      conn1.end(),
      conn2.end(),
      conn3.end(),
      conn4.end(),
      conn5.end(),
      monitor.end(),
    ]);
  }
}

const postgresAccount = {
  pixTransfer,
  createInitialAccounts,
};

export default postgresAccount;
