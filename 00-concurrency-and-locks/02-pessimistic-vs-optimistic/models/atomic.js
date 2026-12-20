import { setTimeout as sleep } from "node:timers/promises";

export async function runAtomicDebit(
  pool,
  { accountId, amount, thinkTimeMs = 0 },
) {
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
