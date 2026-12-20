import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { Database } from "./database.js";

export class AccountsDatabase extends Database {
  #schema = new AsyncLocalStorage();

  config() {
    const config = super.config();
    const schema = this.#schema.getStore();
    if (schema) config.options = `-c search_path=${schema}`;
    return config;
  }

  async withSchema(run) {
    const schema = `accounts_${randomUUID().replaceAll("-", "")}`;
    await this.query(`CREATE SCHEMA ${schema}`);
    try {
      return await this.#schema.run(schema, async () => {
        await this.createTable();
        return run();
      });
    } finally {
      await this.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  }
}
