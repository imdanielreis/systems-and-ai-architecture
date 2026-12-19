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

async function resetShift(client, shiftId) {
  await client.query(
    "UPDATE professionals SET currently_on_duty = $1 WHERE shift_id = $2",
    [true, shiftId],
  );
}

async function runWriteSkewScenario(
  isolationLevel,
  { shiftId = 1, minOnDuty = 1 } = {},
) {
  const sqlLevel = ISOLATION_LEVELS[isolationLevel];
  if (!sqlLevel) {
    throw new Error(`Nível de isolamento inválido: ${isolationLevel}`);
  }

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  let serializationError = null;
  let removedByConn1 = false;
  let removedByConn2 = false;
  let updatedConn1 = false;
  let updatedConn2 = false;

  try {
    await resetShift(monitor, shiftId);

    const [{ rows: pid1Rows }, { rows: pid2Rows }] = await Promise.all([
      conn1.query("SELECT pg_backend_pid() AS pid"),
      conn2.query("SELECT pg_backend_pid() AS pid"),
    ]);
    const pid1 = pid1Rows[0].pid;
    const pid2 = pid2Rows[0].pid;

    await conn1.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);
    await conn2.query(`BEGIN ISOLATION LEVEL ${sqlLevel}`);

    console.log(
      `\n[${sqlLevel}] Cenário: Write Skew (turno ${shiftId}, mínimo exigido: ${minOnDuty})`,
    );

    const { rows: rows1 } = await conn1.query(
      "SELECT id, name FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id",
      [true, shiftId],
    );

    const { rows: rows2 } = await conn2.query(
      "SELECT id, name FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id",
      [true, shiftId],
    );

    const doctor1Id = rows1[0]?.id;
    const doctor1Name = rows1[0]?.name;
    const doctor2Id = rows2[1]?.id;
    const doctor2Name = rows1[1]?.name;

    console.log(
      `Ativos vistos por conn1: ${rows1.length} | alvo id: ${doctor1Id} - ${doctor1Name}`,
    );
    console.log(
      `Ativos vistos por conn2: ${rows2.length} | alvo id: ${doctor2Id} - ${doctor2Name}`,
    );

    if (rows1.length > minOnDuty && doctor1Id !== undefined) {
      const res1 = await leave(conn1, doctor1Id);
      updatedConn1 = res1.rowCount === 1;
      console.log(
        `UPDATE pendente (conn1, id ${doctor1Id} - ${doctor1Name}): rowCount=${res1.rowCount} (aguardando COMMIT)`,
      );
    }

    if (
      rows2.length > minOnDuty &&
      doctor2Id !== undefined &&
      doctor2Id !== doctor1Id
    ) {
      const res2 = await leave(conn2, doctor2Id);
      updatedConn2 = res2.rowCount === 1;
      console.log(
        `UPDATE pendente (conn2, id ${doctor2Id} - ${doctor2Name}): rowCount=${res2.rowCount} (aguardando COMMIT)`,
      );
    }

    const { rows: locks } = await monitor.query(
      `SELECT pid, locktype, relation::regclass::text AS table_name, mode, granted
       FROM pg_locks
       WHERE pid IN ($1, $2) AND locktype IN ('relation', 'transactionid', 'tuple', 'page')
       ORDER BY pid, locktype, mode`,
      [pid1, pid2],
    );
    console.table(locks);

    await conn1.query("COMMIT");
    removedByConn1 = updatedConn1;
    console.log(
      `COMMIT conn1 | removido do plantão (id ${doctor1Id} - ${doctor1Name}): ${removedByConn1}`,
    );

    try {
      await conn2.query("COMMIT");
      removedByConn2 = updatedConn2;
      console.log(
        `COMMIT conn2 | removido do plantão (id ${doctor2Id} - ${doctor2Name}): ${removedByConn2}`,
      );
    } catch (error) {
      if (error.code === "40001") {
        serializationError = error;
        removedByConn2 = false;
        await conn2.query("ROLLBACK").catch(() => {});
        console.log(
          `[40001] ROLLBACK conn2 | id ${doctor2Id} - ${doctor2Name} não foi removido (permaneceu no plantão): ${error.message}`,
        );
      } else {
        throw error;
      }
    }

    const { rows } = await monitor.query(
      "SELECT COUNT(*) AS count FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2",
      [true, shiftId],
    );
    const activeCount = Number(rows[0].count);
    const hasAnomaly = activeCount < minOnDuty;

    console.log(`Quantidade de médicos de plantão ao final: ${activeCount}`);

    if (hasAnomaly) {
      console.log(
        `[WRITE SKEW DETECTADO · ${sqlLevel}] conn1 leu ${rows1.length} e conn2 leu ${rows2.length} ativos, mas atualizaram linhas diferentes (${doctor1Id} - ${doctor1Name} e ${doctor2Id} - ${doctor2Name}). Sem conflito na mesma linha, ambos os commits passaram e o mínimo (${minOnDuty}) foi violado.`,
      );
    } else if (serializationError) {
      console.log(
        `[OK · WRITE SKEW EVITADO · ${sqlLevel}] O PostgreSQL detectou a dependência cruzada (SSI) e abortou conn2 (40001), preservando ${activeCount} médico(s) ativo(s).`,
      );
    } else {
      console.log(
        `[OK · ${sqlLevel}] Invariante preservada (${activeCount} ativo(s), mínimo: ${minOnDuty}).`,
      );
    }

    return {
      isolationLevel,
      sqlLevel,
      activeCount,
      minOnDuty,
      hasAnomaly,
      removedByConn1,
      removedByConn2,
      serializationError: serializationError
        ? { code: serializationError.code, message: serializationError.message }
        : null,
      locks,
    };
  } catch (error) {
    await Promise.allSettled([
      conn1.query("ROLLBACK"),
      conn2.query("ROLLBACK"),
    ]);
    throw error;
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}

function createSignal() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pessimisticProfessional() {
  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();
  const shiftId = 1;
  const minOnDuty = 1;
  const holdMs = 300; // abaixo do lock_timeout (2000ms)

  const conn1Locked = createSignal();
  const conn2AboutToLock = createSignal();
  const snapshotTaken = createSignal();
  let conn1Failed = false;

  async function runWorker(
    client,
    name,
    doctorId,
    { beforeLockAttempt, onLockAcquired, waitBeforeCommit } = {},
  ) {
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL lock_timeout = '2000ms'");

      beforeLockAttempt?.();

      const { rows } = await client.query(
        "SELECT id, name FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id FOR UPDATE",
        [true, shiftId],
      );

      console.log(`[${name}] lock adquirido:`, rows);
      onLockAcquired?.();

      if (waitBeforeCommit) {
        await waitBeforeCommit();
      }

      const stillActive = rows.some((row) => row.id === doctorId);
      if (rows.length <= minOnDuty || !stillActive) {
        await client.query("ROLLBACK");
        console.log(
          `[${name}] saída recusada pela regra (mínimo: ${minOnDuty})`,
        );
        return;
      }

      await client.query(
        "UPDATE professionals SET currently_on_duty = $1, version = version + 1 WHERE id = $2",
        [false, doctorId],
      );

      await client.query("COMMIT");
      console.log(`[${name}] COMMIT concluído | removido id ${doctorId}`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.log(`[${name}] Erro:`, error.code, error.message);
      throw error;
    }
  }

  try {
    await resetShift(monitor, shiftId);

    const [{ rows: pid1Rows }, { rows: pid2Rows }] = await Promise.all([
      conn1.query("SELECT pg_backend_pid() AS pid"),
      conn2.query("SELECT pg_backend_pid() AS pid"),
    ]);
    const pid1 = pid1Rows[0].pid;
    const pid2 = pid2Rows[0].pid;

    console.log(`PIDs | conn1: ${pid1} | conn2: ${pid2}`);

    const conn1Task = runWorker(conn1, "conn1", 1, {
      onLockAcquired: () => conn1Locked.resolve(),
      waitBeforeCommit: () =>
        Promise.all([snapshotTaken.promise, sleep(holdMs)]),
    })
      .catch(() => {
        conn1Failed = true;
      })
      .finally(() => {
        conn1Locked.resolve();
      });

    const conn2Task = (async () => {
      try {
        await conn1Locked.promise;
        if (conn1Failed) return;

        await runWorker(conn2, "conn2", 2, {
          beforeLockAttempt: () => conn2AboutToLock.resolve(),
        }).catch(() => {});
      } finally {
        conn2AboutToLock.resolve();
      }
    })();

    const monitorTask = (async () => {
      try {
        await conn2AboutToLock.promise;
        if (conn1Failed) return;

        await sleep(100);

        const { rows: locks } = await monitor.query(
          `SELECT
             pid,
             locktype,
             relation::regclass::text AS table_name,
             transactionid::text AS xid,
             mode,
             granted,
             pg_blocking_pids(pid) AS blocked_by
           FROM pg_locks
           WHERE pid = ANY($1::int[])
             AND locktype IN ('relation', 'transactionid', 'tuple')
           ORDER BY granted, pid, locktype, mode`,
          [[pid1, pid2]],
        );

        console.log("\nSnapshot pg_locks durante a espera:");
        console.table(locks);
      } finally {
        snapshotTaken.resolve();
      }
    })();

    await Promise.all([conn1Task, conn2Task, monitorTask]);

    const { rows } = await monitor.query(
      "SELECT COUNT(*) AS count FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2",
      [true, shiftId],
    );
    const activeCount = Number(rows[0].count);

    console.log(`Quantidade de médicos de plantão ao final: ${activeCount}`);
  } finally {
    await Promise.allSettled([conn1.end(), conn2.end(), monitor.end()]);
  }
}

const ISOLATION_LEVELS = {
  read_committed: "READ COMMITTED",
  repeatable_read: "REPEATABLE READ",
  serializable: "SERIALIZABLE",
};

const postgres_account = {
  ISOLATION_LEVELS,
  runWriteSkewScenario,
  initialShift,
  pessimisticProfessional,
};

export default postgres_account;
