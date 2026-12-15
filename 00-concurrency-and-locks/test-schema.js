export async function createTestSchema(t, database) {
  const client = await database.getNewClient();
  const schema = `locks_test_${client.processID}`;
  const options = process.env.PGOPTIONS;

  try {
    await client.query(`CREATE SCHEMA ${schema}`);
  } catch (error) {
    await client.end();
    throw error;
  }

  t.after(async () => {
    if (options === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = options;
    try {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  });

  process.env.PGOPTIONS = `-c search_path=${schema}`;
  await database.createTable();
}
