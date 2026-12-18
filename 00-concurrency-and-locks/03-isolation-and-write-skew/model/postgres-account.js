import database from "../infra/database-postgres.js";

async function initialShift() {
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

const postgres_account = {
  initialShift,
};

export default postgres_account;
