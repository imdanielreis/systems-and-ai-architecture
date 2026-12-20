export async function seedAccounts(client, count) {
  if (!Number.isInteger(count) || count < 2 || count > 1000) {
    throw new RangeError("Use de 2 a 1000 contas.");
  }
  await client.query("TRUNCATE accounts");
  await client.query(
    `INSERT INTO accounts
     SELECT id, COALESCE((ARRAY['Alice','Bruno','Karla'])[id], 'Conta ' || id), 100
     FROM generate_series(1, $1::int) id`,
    [count],
  );
}

export async function balances(client) {
  const { rows } = await client.query(
    "SELECT id, name, (balance * 100)::bigint AS cents FROM accounts ORDER BY id",
  );
  return rows.map(({ id, name, cents }) => ({
    id,
    name,
    cents: Number(cents),
  }));
}

export function reconcile(before, after, results) {
  const expected = new Map(before.map(({ id, cents }) => [id, cents]));
  for (const { status, from, to, cents } of results) {
    if (status !== "COMMITTED") continue;
    expected.set(from, expected.get(from) - cents);
    expected.set(to, expected.get(to) + cents);
  }
  const total = (rows) => rows.reduce((sum, row) => sum + row.cents, 0);
  const initialTotal = total(before);
  const finalTotal = total(after);
  return {
    initialTotal,
    finalTotal,
    totalPreserved: initialTotal === finalTotal,
    hasNegativeBalance: after.some((row) => row.cents < 0),
    reconciled:
      expected.size === after.length &&
      after.every(({ id, cents }) => expected.get(id) === cents),
  };
}
