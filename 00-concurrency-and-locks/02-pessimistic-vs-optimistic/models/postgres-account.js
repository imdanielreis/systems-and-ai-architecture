import database from "../infra/database-postgres.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createInitialAccounts() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance, version) VALUES ($1, $2, $3)",
      [1, 1_000_000, 1],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

async function runNoLockDebit(pool, accountId, amount, thinkTimeMs = 0) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      "SELECT balance FROM accounts WHERE id = $1",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    if (currentBalance < amount) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        readBalance: currentBalance,
        reason: "Saldo insuficiente",
      };
    }

    const newBalance = currentBalance - amount;
    await client.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
      newBalance,
      accountId,
    ]);

    await client.query("COMMIT");
    return {
      success: true,
      retries: 0,
      pid: client.processID,
      readBalance: currentBalance,
      writtenBalance: newBalance,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function runPessimisticDebit(
  pool,
  accountId,
  amount,
  thinkTimeMs = 0,
  { lockTimeoutMs = 3000 } = {},
) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);

    const { rows } = await client.query(
      "SELECT balance FROM accounts WHERE id = $1 FOR UPDATE",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    if (currentBalance < amount) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        readBalance: currentBalance,
        reason: "Saldo insuficiente",
      };
    }

    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    const newBalance = currentBalance - amount;
    await client.query(
      "UPDATE accounts SET balance = $1, version = version + 1 WHERE id = $2",
      [newBalance, accountId],
    );

    await client.query("COMMIT");
    return {
      success: true,
      retries: 0,
      pid: client.processID,
      readBalance: currentBalance,
      writtenBalance: newBalance,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "55P03") {
      return {
        success: false,
        retries: 0,
        timeout: true,
        reason: "Tempo de espera pelo lock esgotado",
      };
    }
    throw error;
  } finally {
    client.release();
  }
}

async function runOptimisticDebit(
  pool,
  accountId,
  amount,
  thinkTimeMs = 0,
  options = {},
) {
  const { maxRetries = 100, backoff = false } =
    typeof options === "number" ? { maxRetries: options } : options;

  for (let retries = 0; retries <= maxRetries; retries++) {
    if (backoff && retries > 0) {
      const limitMs = Math.min(50, 2 ** retries);
      await sleep(Math.floor(Math.random() * (limitMs + 1)));
    }

    const { rows } = await pool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    const currentVersion = Number(rows[0]?.version);

    if (currentBalance < amount) {
      return {
        success: false,
        retries,
        readBalance: currentBalance,
        version: currentVersion,
        reason: "Saldo insuficiente",
      };
    }

    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    const newBalance = currentBalance - amount;
    const { rowCount } = await pool.query(
      `UPDATE accounts
          SET balance = $1,
              version = version + 1
        WHERE id = $2
          AND version = $3`,
      [newBalance, accountId, currentVersion],
    );

    if (rowCount === 1) {
      return {
        success: true,
        retries,
        readBalance: currentBalance,
        writtenBalance: newBalance,
        previousVersion: currentVersion,
        version: currentVersion + 1,
      };
    }
  }

  return {
    success: false,
    retries: maxRetries,
    conflict: true,
    reason: "Excedeu maxRetries",
  };
}

async function runAtomicDebit(pool, accountId, amount, thinkTimeMs = 0) {
  if (thinkTimeMs > 0) {
    await sleep(thinkTimeMs);
  }

  const { rowCount, rows } = await pool.query(
    `UPDATE accounts
        SET balance = balance - $1,
            version = version + 1
      WHERE id = $2
        AND balance >= $1
      RETURNING balance, version`,
    [amount, accountId],
  );

  if (rowCount === 1) {
    return {
      success: true,
      retries: 0,
      writtenBalance: Number(rows[0].balance),
      version: Number(rows[0].version),
    };
  }

  return { success: false, retries: 0, reason: "Saldo insuficiente" };
}

const DEBIT_STRATEGIES = {
  none: runNoLockDebit,
  pessimistic: runPessimisticDebit,
  optimistic: runOptimisticDebit,
  atomic: runAtomicDebit,
};

const postgresAccount = {
  createInitialAccounts,
  runNoLockDebit,
  runPessimisticDebit,
  runOptimisticDebit,
  runAtomicDebit,
  DEBIT_STRATEGIES,
};

export default postgresAccount;
