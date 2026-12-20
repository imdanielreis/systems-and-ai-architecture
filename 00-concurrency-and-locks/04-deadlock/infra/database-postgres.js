import { randomUUID } from "node:crypto";
import pg from "pg";
import { Database } from "../../infra/database.js";

const database = new Database(pg);

export async function withLab(workers, run) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 50) {
    throw new RangeError("Use de 1 a 50 workers.");
  }

  const config = { connectionTimeoutMillis: 5000 };
  const schema = "deadlock_" + randomUUID().replaceAll("-", "");
  const admin = await database.getNewClient(config);
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    try {
      const pool = database.getPool(workers + 1, {
        ...config,
        options: `-c search_path=${schema}`,
        application_name: schema,
      });
      const clients = [];
      try {
        const connections = await Promise.allSettled(
          Array.from({ length: workers + 1 }, () => pool.connect()),
        );
        for (const result of connections) {
          if (result.status === "fulfilled") clients.push(result.value);
        }
        const failure = connections.find((r) => r.status === "rejected");
        if (failure) throw failure.reason;
        const [monitor, ...sessions] = clients;
        await monitor.query(`CREATE TABLE accounts (
          id integer PRIMARY KEY,
          name text NOT NULL,
          balance numeric(12,2) NOT NULL
            CONSTRAINT accounts_balance_non_negative CHECK (balance >= 0)
        )`);
        return await run({ monitor, sessions, schema });
      } finally {
        for (const client of clients) client.release();
        await pool.end();
      }
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await admin.end();
  }
}
