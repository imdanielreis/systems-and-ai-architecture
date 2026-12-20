export class Database {
  constructor(pg) {
    this.pg = pg;
  }

  config() {
    return {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT) || 5432,
      user: process.env.POSTGRES_USER,
      database: process.env.POSTGRES_DB,
      password: process.env.POSTGRES_PASSWORD,
      ssl: false,
    };
  }

  async getNewClient(options = {}) {
    const client = new this.pg.Client({ ...this.config(), ...options });
    await client.connect();
    return client;
  }

  getPool(max = 20, options = {}) {
    return new this.pg.Pool({ ...this.config(), ...options, max });
  }

  async query(sql, values) {
    const client = await this.getNewClient();
    try {
      return await client.query(sql, values);
    } finally {
      await client.end();
    }
  }
}
