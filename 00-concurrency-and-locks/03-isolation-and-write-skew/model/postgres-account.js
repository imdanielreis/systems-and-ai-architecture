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

async function leave(client, id) {
  return client.query(
    "UPDATE professionals SET currently_on_duty = $1 WHERE id = $2",
    [false, id],
  );
}

async function leaveWork(isolationLevel) {
  const sqlLevel = ISOLATION_LEVELS[isolationLevel];

  if (!sqlLevel) {
    throw new Error(`Nível de isolamento inválido: ${isolationLevel}`);
  }

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  const shiftId = 1;

  let updatedConn1 = false;
  let updatedConn2 = false;
  let removedByConn1 = false;
  let removedByConn2 = false;

  try {
    await conn1.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);
    await conn2.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);

    console.log(
      isolationLevel,
      " Cenário: Write Skew (mínimo exigido: 1 médico de plantão)",
    );

    const { rows: rows1 } = await conn1.query(
      "SELECT id FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id",
      [true, shiftId],
    );

    console.log(
      "Ativos vistos por conn1:",
      rows1.length,
      "| removendo id:",
      rows1[0]?.id,
    );

    const { rows: rows2 } = await conn2.query(
      "SELECT id FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id",
      [true, shiftId],
    );

    console.log(
      "Ativos vistos por conn2:",
      rows2.length,
      "| removendo id:",
      rows2[1]?.id,
    );

    if (rows1.length > 1) {
      const leaveConn1 = await leave(conn1, rows1[0]?.id);
      console.log(
        "Pendente para saída do plantão conn1: ",
        leaveConn1.rowCount === 1,
      );
      updatedConn1 = leaveConn1.rowCount === 1;
    }

    if (rows2.length > 1) {
      const leaveConn2 = await leave(conn2, rows2[1]?.id);
      console.log(
        "Pendente para saída do plantão do plantão conn2: ",
        leaveConn2.rowCount === 1,
      );
      updatedConn2 = leaveConn2.rowCount === 1;
    }

    await conn1.query("COMMIT");
    removedByConn1 = updatedConn1;

    console.log(`COMMIT conn1 | removido do plantão (id 1): ${removedByConn1}`);

    try {
      await conn2.query("COMMIT");
      removedByConn2 = updatedConn2;
      console.log(
        `COMMIT conn2 | removido do plantão (id 2): ${removedByConn1}`,
      );
    } catch (error) {
      if (error.code === "40001") {
        removedByConn2 = false;
        await conn2.query("ROLLBACK").catch(() => {});
        console.log(`[40001] conn2 abortada pelo PostgreSQL: ${error.message}`);
      } else {
        throw error;
      }
    }

    const { rows } = await monitor.query(
      "SELECT COUNT(*) AS count FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2",
      [true, shiftId],
    );

    const activeCount = Number(rows[0].count);
    console.log("Quantidade de médicos de plantão: ", activeCount);

    if (activeCount === 0) {
      console.log(
        isolationLevel,
        " Cada transação validou o mesmo snapshot",
        rows1.length,
        ", mas atualizou linhas diferentes",
        rows1[0]?.id,
        ", ",
        rows2[1]?.id,
        ". Como não houve conflito na mesma linha, ambos os commits passaram e o hospital ficou sem médicos :(",
      );
    }
  } catch (error) {
    await conn1.query("ROLLBACK").catch(() => {});
    await monitor.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await conn1.end();
    await conn2.end();

    await monitor.query("UPDATE professionals SET currently_on_duty = $1", [
      true,
    ]);

    await monitor.end();
  }
}

const ISOLATION_LEVELS = {
  read_committed: "READ COMMITTED",
  repeatable_read: "REPEATABLE READ",
  serializable: "SERIALIZABLE",
};

const postgres_account = {
  ISOLATION_LEVELS,
  leaveWork,
  initialShift,
};

export default postgres_account;
