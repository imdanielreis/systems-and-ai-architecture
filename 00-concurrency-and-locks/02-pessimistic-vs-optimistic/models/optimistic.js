import { setTimeout as sleep } from "node:timers/promises";

export async function runOptimisticDebit(
  pool,
  { accountId, amount, thinkTimeMs = 0, maxRetries = 100, backoff = false },
) {
  for (let retries = 0; retries <= maxRetries; retries++) {
    if (backoff && retries > 0) {
      const limitMs = Math.min(50, 2 ** retries);
      await sleep(Math.floor(Math.random() * (limitMs + 1)));
    }

    const { rows } = await pool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );

    if (!rows.length) {
      return {
        success: false,
        retries,
        reason: "Conta inexistente",
      };
    }

    const currentBalance = Number(rows[0].balance);
    const currentVersion = Number(rows[0].version);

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

    const written = await pool.query(
      `UPDATE accounts
          SET balance = balance - $1,
              version = version + 1
        WHERE id = $2
          AND version = $3
          AND balance >= $1
        RETURNING balance, version`,
      [amount, accountId, currentVersion],
    );

    if (written.rowCount === 1) {
      return {
        success: true,
        retries,
        readBalance: currentBalance,
        writtenBalance: Number(written.rows[0].balance),
        previousVersion: currentVersion,
        version: Number(written.rows[0].version),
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
