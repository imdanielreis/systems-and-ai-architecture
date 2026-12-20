import { runAtomicDebit } from "./atomic.js";
import { runOptimisticDebit } from "./optimistic.js";
import { runPessimisticDebit } from "./pessimistic.js";
import { runNoLockDebit } from "./no-lock.js";
import database from "../infra/database-postgres.js";

async function createInitialAccounts() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance, version) VALUES ($1, $2, $3)",
      [1, 1_000_000, 1],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

const DEBIT_STRATEGIES = {
  none: runNoLockDebit,
  pessimistic: runPessimisticDebit,
  optimistic: runOptimisticDebit,
  atomic: runAtomicDebit,
};

const postgresAccount = {
  createInitialAccounts,
  runNoLockDebit,
  runPessimisticDebit,
  runOptimisticDebit,
  runAtomicDebit,
  DEBIT_STRATEGIES,
};

export default postgresAccount;
