import database from "../infra/database-postgres.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendInitialAccount() {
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

async function runPessimisticDebit(pool, accountId, amount, thinkTimeMs = 0) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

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

async function runOptimisticDebit(
  pool,
  accountId,
  amount,
  thinkTimeMs = 0,
  maxRetries = 100,
) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const { rows } = await pool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    const currentVersion = Number(rows[0]?.version);

    if (currentBalance < amount) {
      return {
        success: false,
        retries: attempt - 1,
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
        retries: attempt - 1,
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
  sendInitialAccount,
  runNoLockDebit,
  runPessimisticDebit,
  runOptimisticDebit,
  runAtomicDebit,
  DEBIT_STRATEGIES,
};

export default postgresAccount;
