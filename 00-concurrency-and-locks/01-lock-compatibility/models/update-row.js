export async function updateRow(lab, id) {
  const { conn1, conn2, decision, lockTimeoutMs } = lab;

  await conn1.query("BEGIN");
  await conn1.query(
    "UPDATE accounts SET balance = balance - 100 WHERE id = $1",
    [id],
  );

  async function runSecond() {
    await conn2.query("BEGIN");
    await conn2.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);
    await conn2.query(
      "UPDATE accounts SET balance = balance - 50 WHERE id = $1",
      [id],
    );

    await conn2.query("COMMIT");
  }

  const pending = lab.trackSecond(runSecond());
  await lab.snapshot();
  await conn1.query(decision);
  lab.firstFinished();
  return pending;
}
