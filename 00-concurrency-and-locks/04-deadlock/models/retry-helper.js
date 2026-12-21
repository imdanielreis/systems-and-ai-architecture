import { setTimeout as sleep } from "node:timers/promises";

export async function runWithRetry(
  client,
  action,
  {
    maxRetries = 5,
    baseDelayMs = 50,
    maxDelayMs = 1000,
    lockTimeoutMs = 0,
    statementTimeoutMs = 10000,
  } = {},
) {
  if (
    ![
      maxRetries,
      baseDelayMs,
      maxDelayMs,
      lockTimeoutMs,
      statementTimeoutMs,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    maxRetries > 10
  ) {
    throw new RangeError("Parâmetros de retry ou timeout inválidos.");
  }

  const events = [];
  let backoffMs = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query(
        `SELECT set_config('lock_timeout', $1, true),
                set_config('statement_timeout', $2, true)`,
        [`${lockTimeoutMs}ms`, `${statementTimeoutMs}ms`],
      );
      await action(attempt);
      await client.query("COMMIT");
      return { status: "COMMITTED", retries: attempt, events, backoffMs };
    } catch (error) {
      let rollbackError;
      try {
        await client.query("ROLLBACK");
      } catch (failure) {
        rollbackError = failure;
      }
      const code = error.code ?? "UNKNOWN";
      const retry = !rollbackError && code === "40P01" && attempt < maxRetries;
      const delay = retry
        ? Math.min(
            maxDelayMs,
            baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 40),
          )
        : 0;
      events.push({ code, attempt: attempt + 1, delay });
      if (!retry) {
        const status =
          error.domainStatus ??
          {
            "40P01": "DEADLOCK_EXHAUSTED",
            "55P03": "LOCK_TIMEOUT",
            23514:
              error.constraint === "accounts_balance_non_negative"
                ? "CHECK_VIOLATION"
                : "ERROR",
          }[code] ??
          "ERROR";
        return {
          status,
          code,
          error: error.message,
          rollbackError,
          retries: attempt,
          events,
          backoffMs,
        };
      }
      backoffMs += delay;
      await sleep(delay);
    }
  }
}
