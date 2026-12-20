import pg from "pg";
import { AccountsDatabase } from "../../infra/accounts-database.js";

class LabDatabase extends AccountsDatabase {
  createTable() {
    return this.query(
      "CREATE TABLE accounts (id INT PRIMARY KEY, balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00, version INT NOT NULL DEFAULT 1);",
    );
  }
}

export default new LabDatabase(pg);
