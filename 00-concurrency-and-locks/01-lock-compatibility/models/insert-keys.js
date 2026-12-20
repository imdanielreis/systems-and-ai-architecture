export async function insertKeys(lab, firstId, secondId) {
  const { conn1, conn2, decision, lockTimeoutMs } = lab;

  await conn1.query("BEGIN");
  await conn1.query("INSERT INTO accounts (id, balance) VALUES ($1, 1000)", [
    firstId,
  ]);

  async function runSecond() {
    await conn2.query("BEGIN");
    await conn2.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);
    await conn2.query("INSERT INTO accounts (id, balance) VALUES ($1, 1000)", [
      secondId,
    ]);

    await conn2.query("COMMIT");
  }

  const pending = lab.trackSecond(runSecond());
  await lab.snapshot();
  await conn1.query(decision);
  lab.firstFinished();
  return pending;
}
