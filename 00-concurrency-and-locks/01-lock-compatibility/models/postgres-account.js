import database from "../infra/database-postgres.js";

async function seedInitialAccounts() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance) VALUES ($1, $2), ($3, $4)",
      [1, 1000.0, 2, 1000.0],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

async function proveConcurrentInsertLockConflict() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance) VALUES ($1, $2)",
      [3, 1000.0],
    );

    const conn2Task = (async () => {
      try {
        await conn2.query("BEGIN");
        await conn2.query("SET LOCAL lock_timeout = '1s'");
        await conn2.query(
          "INSERT INTO accounts (id, balance) VALUES ($1, $2)",
          [3, 1000.0],
        );
        await conn2.query("COMMIT");
        return { blocked: false };
      } catch (error) {
        await conn2.query("ROLLBACK");
        return { blocked: true, reason: error.message };
      }
    })();

    await sleep(150);

    const locks = await monitor.query(
      `SELECT
         pid,
         locktype,
         relation::regclass AS table_name,
         mode,
         granted
       FROM pg_locks
       WHERE pid IN ($1, $2)
         AND (relation = 'accounts'::regclass OR locktype = 'transactionid')
       ORDER BY pid, granted DESC;`,
      [conn1.processID, conn2.processID],
    );

    console.log(
      `conn1 PID: ${conn1.processID} | conn2 PID: ${conn2.processID}`,
    );
    console.table(locks.rows);

    const conn2Result = await conn2Task;
    console.log("Resultado conn2:", conn2Result);

    await conn1.query("COMMIT");
    console.log("conn1 comitada com sucesso.");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
    await conn2.end();
    await monitor.end();
  }
}

const postgres_account = {
  seedInitialAccounts,
  proveConcurrentInsertLockConflict,
};

export default postgres_account;
