import { setTimeout as sleep } from "node:timers/promises";

async function rollbackKeeping(client, error) {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    error.rollbackError = rollbackError;
  }
}

export async function runPessimisticDebit(
  pool,
  { accountId, amount, thinkTimeMs = 0, lockTimeoutMs = 3000 },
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

    if (!rows.length) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        reason: "Conta inexistente",
      };
    }

    const currentBalance = Number(rows[0].balance);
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

    const written = await client.query(
      `UPDATE accounts
          SET balance = balance - $1,
              version = version + 1
        WHERE id = $2
        RETURNING balance, version`,
      [amount, accountId],
    );

    if (written.rowCount !== 1) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        readBalance: currentBalance,
        reason: "Conta inexistente",
      };
    }

    await client.query("COMMIT");
    return {
      success: true,
      retries: 0,
      pid: client.processID,
      readBalance: currentBalance,
      writtenBalance: Number(written.rows[0].balance),
      version: Number(written.rows[0].version),
    };
  } catch (error) {
    await rollbackKeeping(client, error);
    if (error.code === "55P03") {
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        timeout: true,
        reason: "Tempo de espera pelo lock esgotado",
      };
    }
    throw error;
  } finally {
    client.release();
  }
}
