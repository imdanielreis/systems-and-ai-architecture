import pg from "pg";
import { Database } from "../../infra/database.js";

class AccountsDatabase extends Database {
  dropTable() {
    return this.query("DROP TABLE IF EXISTS accounts;");
  }

  createTable() {
    return this.query(
      "CREATE TABLE accounts (id INT PRIMARY KEY, balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00, version INT NOT NULL DEFAULT 1);",
    );
  }
}

export default new AccountsDatabase(pg);
