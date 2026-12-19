import database from "../infra/database-postgres.js";

export async function initialShift() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO shifts (id, shift_name, version) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)",
      [1, "Manhã", 1, 2, "Tarde", 1, 3, "Noite", 1],
    );

    await conn1.query(
      "INSERT INTO professionals (id, shift_id, name, currently_on_duty, version) VALUES ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10)",
      [1, 1, "Ana", true, 1, 2, 1, "Bruno", true, 1],
    );

    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

export async function leave(client, id) {
  return client.query(
    "UPDATE professionals SET currently_on_duty = $1 WHERE id = $2",
    [false, id],
  );
}

export async function resetShift(client, shiftId) {
  console.log(
    "\n",
    " ==================================================================================== ",
    " ==================================================================================== ",
  );

  await client.query(
    "UPDATE professionals SET currently_on_duty = $1 WHERE shift_id = $2",
    [true, shiftId],
  );
}

export async function countActiveProfessionalOnShift(client, shiftId) {
  const { rows } = await client.query(
    "SELECT COUNT(*) AS count FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2",
    [true, shiftId],
  );

  return Number(rows[0].count);
}

export async function selectActiveProfessionalsOnShift(
  client,
  shiftId,
  { forUpdate = false, lockShift = false } = {},
) {
  if (lockShift) {
    const shift = await client.query(
      "SELECT id FROM shifts WHERE id = $1 FOR UPDATE",
      [shiftId],
    );
    if (!shift.rowCount) throw new Error("Turno não encontrado.");
  }
  const lockClause = forUpdate ? " FOR UPDATE" : "";
  const { rows } = await client.query(
    `SELECT id, name FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id${lockClause}`,
    [true, shiftId],
  );

  return rows;
}
