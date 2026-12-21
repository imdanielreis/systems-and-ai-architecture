import { setTimeout as sleep } from "node:timers/promises";

async function rollbackKeeping(client, error) {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    error.rollbackError = rollbackError;
  }
}

export async function runNoLockDebit(
  pool,
  { accountId, amount, thinkTimeMs = 0, gate },
) {
  const client = await pool.connect();
  let joined = false;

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

    if (gate) {
      joined = true;
      await gate.arrive();
    }

    if (!rows.length) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        reason: "Conta inexistente",
      };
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
    if (gate && !joined) await gate.arrive();
    await rollbackKeeping(client, error);
    throw error;
  } finally {
    client.release();
  }
}
