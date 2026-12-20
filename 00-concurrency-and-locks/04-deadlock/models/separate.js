import { validate, reject, pause } from "./transfer.js";
import { runWithRetry } from "./retry-helper.js";

export async function separate(client, request) {
  return runWithRetry(
    client,
    async (attempt) => {
      validate(request);
      const { from, to, cents, ordered = true } = request;
      const ids = [from, to];
      if (ordered) ids.sort((a, b) => a - b);

      const rows = [];
      for (const id of ids) {
        const result = await client.query(
          `SELECT id, (balance * 100)::bigint AS cents
       FROM accounts WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (!result.rowCount) reject("ACCOUNT_NOT_FOUND");
        rows.push(result.rows[0]);
        if (id === ids[0]) await pause(request, attempt);
      }
      const source = rows.find((row) => row.id === from);
      if (!request.skipAppBalanceCheck && Number(source.cents) < cents)
        reject("INSUFFICIENT_FUNDS");

      await client.query(
        "UPDATE accounts SET balance = balance - $1::numeric / 100 WHERE id = $2",
        [cents, from],
      );
      await client.query(
        "UPDATE accounts SET balance = balance + $1::numeric / 100 WHERE id = $2",
        [cents, to],
      );
    },
    request,
  );
}
