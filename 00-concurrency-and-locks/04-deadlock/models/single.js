import { reject } from "./transfer-error.js";
import { basic } from "./basic.js";
import { conditional } from "./conditional.js";
import { separate } from "./separate.js";

export async function single(client, request, pause) {
  const { from, to, cents } = request;
  const { rows } = await client.query(
    `SELECT id, (balance * 100)::bigint AS cents
     FROM accounts WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
    [[from, to]],
  );
  if (rows.length !== 2) reject("ACCOUNT_NOT_FOUND");
  const source = rows.find((row) => row.id === from);
  if (!request.skipAppBalanceCheck && Number(source.cents) < cents)
    reject("INSUFFICIENT_FUNDS");
  await pause();

  await client.query(
    "UPDATE accounts SET balance = balance - $1::numeric / 100 WHERE id = $2",
    [cents, from],
  );
  await client.query(
    "UPDATE accounts SET balance = balance + $1::numeric / 100 WHERE id = $2",
    [cents, to],
  );
}
