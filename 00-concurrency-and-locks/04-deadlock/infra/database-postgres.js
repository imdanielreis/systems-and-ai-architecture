import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";

export async function withLab(workers, run) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 50) {
    throw new RangeError("Use de 1 a 50 workers.");
  }

  const config = {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT) || 5432,
    user: process.env.POSTGRES_USER,
    database: process.env.POSTGRES_DB,
    password: process.env.POSTGRES_PASSWORD,
    connectionTimeoutMillis: 5000,
  };
  const schema = "deadlock_" + randomUUID().replaceAll("-", "");
  const admin = new Client(config);
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    try {
      const pool = new Pool({
        ...config,
        options: `-c search_path=${schema}`,
        application_name: schema,
        max: workers + 1,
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
