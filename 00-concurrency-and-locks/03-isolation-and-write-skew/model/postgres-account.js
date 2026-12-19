import database from "../infra/database-postgres.js";
import { createSignal, sleep } from "./async-helpers.js";
import { ISOLATION_LEVELS } from "./isolation-levels.js";
import {
  countActiveProfessionalOnShift,
  initialShift,
  leave,
  resetShift,
  selectActiveProfessionalsOnShift,
} from "./shift-repository.js";
import { runWriteSkewScenario } from "./write-skew-scenario.js";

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

const postgres_account = {
  ISOLATION_LEVELS,
  runWriteSkewScenario,
  initialShift,
  pessimisticProfessional,
};

export default postgres_account;
