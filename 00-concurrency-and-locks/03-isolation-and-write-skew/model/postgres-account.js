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

async function countActiveProfessionalOnShift(client, shiftId) {
  const { rows } = await client.query(
    "SELECT COUNT(*) AS count FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2",
    [true, shiftId],
  );

  return Number(rows[0].count);
}

async function selectActiveProfessionalsOnShift(
  client,
  shiftId,
  { forUpdate = false } = {},
) {
  const lockClause = forUpdate ? " FOR UPDATE" : "";
  const { rows } = await client.query(
    `SELECT id, name FROM professionals WHERE currently_on_duty = $1 AND shift_id = $2 ORDER BY id${lockClause}`,
    [true, shiftId],
  );

  return rows;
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
    await conn1.query("SET LOCAL lock_timeout = '3000ms'");
    await conn2.query("SET LOCAL lock_timeout = '3000ms'");

    console.log(
      `\n[${sqlLevel}] Cenário: Write Skew (turno ${shiftId}, mínimo exigido: ${minOnDuty})`,
    );

    const rows1 = await selectActiveProfessionalsOnShift(conn1, shiftId);
    const rows2 = await selectActiveProfessionalsOnShift(conn2, shiftId);

    const doctor1 = rows1[0] ?? null;
    const doctor2 = rows2[1] ?? rows2[0] ?? null;

    console.log(
      `Ativos vistos por conn1: ${rows1.length} | alvo id: ${doctor1?.id ?? null} - ${doctor1?.name ?? null}`,
    );
    console.log(
      `Ativos vistos por conn2: ${rows2.length} | alvo id: ${doctor2?.id ?? null} - ${doctor2?.name ?? null}`,
    );

    if (rows1.length > minOnDuty && doctor1) {
      const res1 = await leave(conn1, doctor1.id);
      updatedConn1 = res1.rowCount === 1;
      console.log(
        `UPDATE pendente (conn1, id ${doctor1.id} - ${doctor1.name}): rowCount=${res1.rowCount} (aguardando COMMIT)`,
      );
    }

    if (
      rows2.length > minOnDuty &&
      doctor2 &&
      (!doctor1 || doctor2.id !== doctor1.id)
    ) {
      const res2 = await leave(conn2, doctor2.id);
      updatedConn2 = res2.rowCount === 1;
      console.log(
        `UPDATE pendente (conn2, id ${doctor2.id} - ${doctor2.name}): rowCount=${res2.rowCount} (aguardando COMMIT)`,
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
      `COMMIT conn1 | removido do plantão (id ${doctor1?.id ?? null} - ${doctor1?.name ?? null}): ${removedByConn1}`,
    );

    try {
      await conn2.query("COMMIT");
      removedByConn2 = updatedConn2;
      console.log(
        `COMMIT conn2 | removido do plantão (id ${doctor2?.id ?? null} - ${doctor2?.name ?? null}): ${removedByConn2}`,
      );
    } catch (error) {
      if (error.code === "40001") {
        serializationError = error;
        removedByConn2 = false;
        await conn2.query("ROLLBACK").catch(() => {});
        console.log(
          `[40001] ROLLBACK conn2 | id ${doctor2?.id ?? null} - ${doctor2?.name ?? null} não foi removido (permaneceu no plantão): ${error.message}`,
        );
      } else {
        throw error;
      }
    }

    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);
    const hasAnomaly = activeCount < minOnDuty;

    console.log(`Quantidade de médicos de plantão ao final: ${activeCount}`);

    if (hasAnomaly) {
      console.log(
        `[WRITE SKEW DETECTADO · ${sqlLevel}] conn1 leu ${rows1.length} e conn2 leu ${rows2.length} ativos, mas atualizaram linhas diferentes (${doctor1?.id ?? null} - ${doctor1?.name ?? null} e ${doctor2?.id ?? null} - ${doctor2?.name ?? null}). Sem conflito na mesma linha, ambos os commits passaram e o mínimo (${minOnDuty}) foi violado.`,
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

      const activeRows = await selectActiveProfessionalsOnShift(
        client,
        shiftId,
        { forUpdate: true },
      );

      console.log(`[${name}] lock adquirido:`, activeRows);
      onLockAcquired?.();

      if (waitBeforeCommit) {
        await waitBeforeCommit();
      }

      const stillActive = activeRows.some((row) => row.id === doctorId);
      if (activeRows.length <= minOnDuty || !stillActive) {
        await client.query("ROLLBACK");
        console.log(
          `[${name}] saída recusada pela regra (mínimo: ${minOnDuty})`,
        );
        return;
      }

      await leave(client, doctorId);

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

    const activeCount = await countActiveProfessionalOnShift(monitor, shiftId);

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
