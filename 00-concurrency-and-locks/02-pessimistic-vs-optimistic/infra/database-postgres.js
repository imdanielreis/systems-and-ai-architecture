import { Client, Pool } from "pg";

async function query(queryObject) {
  let client;

  try {
    client = await getNewClient();

    const result = await client.query(queryObject);
    console.log("inseriu");
    return result;
  } catch (error) {
    const serviceErrorObject = new Error(
      "Erro na conexão com Banco ou na query: " + queryObject,
      {
        cause: error,
      },
    );

    throw serviceErrorObject;
  } finally {
    await client?.end();
  }
}

function getDbConfig() {
  return {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT) || 5432,
    user: process.env.POSTGRES_USER,
    database: process.env.POSTGRES_DB,
    password: process.env.POSTGRES_PASSWORD,
    ssl: false,
  };
}

async function getNewClient() {
  const client = new Client(getDbConfig());
  await client.connect();
  return client;
}

function getPool(max = 20) {
  return new Pool({ ...getDbConfig(), max });
}

async function dropTable() {
  let client;

  try {
    client = await getNewClient();

    const result = await client.query("DROP TABLE IF EXISTS accounts;");
    return result;
  } catch (error) {
    const serviceErrorObject = new Error(
      "Erro na conexão com banco ou na deleção da tabela.",
      {
        cause: error,
      },
    );

    throw serviceErrorObject;
  } finally {
    await client?.end();
  }
}

async function createTable() {
  let client;

  try {
    client = await getNewClient();

    const result = await client.query(
      "CREATE TABLE accounts (id INT PRIMARY KEY, balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00, version INT NOT NULL DEFAULT 1);",
    );
    return result;
  } catch (error) {
    const serviceErrorObject = new Error(
      "Erro na conexão com banco ou na criação da tabela.",
      {
        cause: error,
      },
    );

    throw serviceErrorObject;
  } finally {
    await client?.end();
  }
}

const database = {
  query,
  getPool,
  dropTable,
  createTable,
  getNewClient,
};

export default database;
