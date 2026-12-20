import { validate, reject, pause } from "./transfer.js";
import { runWithRetry } from "./retry-helper.js";

export async function conditional(client, request) {
  return runWithRetry(
    client,
    async (attempt) => {
      validate(request);
      const { from, to, cents, ordered = true } = request;
      const ids = [from, to];
      if (ordered) ids.sort((a, b) => a - b);

      for (const id of ids) {
        const delta = id === from ? -cents : cents;
        const result = await client.query(
          `UPDATE accounts SET balance = balance + $1::numeric / 100
       WHERE id = $2 AND balance + $1::numeric / 100 >= 0`,
          [delta, id],
        );
        if (!result.rowCount) {
          const existing = await client.query(
            "SELECT id FROM accounts WHERE id = $1",
            [id],
          );
          if (!existing.rowCount) reject("ACCOUNT_NOT_FOUND");
          reject("INSUFFICIENT_FUNDS");
        }
        if (id === ids[0]) await pause(request, attempt);
      }
    },
    request,
  );
}
