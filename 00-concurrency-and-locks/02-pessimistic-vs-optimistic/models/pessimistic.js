import { setTimeout as sleep } from "node:timers/promises";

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
