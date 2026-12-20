import { reject } from "./transfer-error.js";
import { basic } from "./basic.js";
import { conditional } from "./conditional.js";

export async function separate(client, request, pause) {
  const { from, to, cents, ordered } = request;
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
    if (id === ids[0]) await pause();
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
}
