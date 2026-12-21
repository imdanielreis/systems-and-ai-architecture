import { rollbackKeeping } from "./async-helpers.js";

export async function lockProfessionals(client, request) {
  const { shiftId, doctorId, minOnDuty, lockTimeoutMs } = request;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SELECT set_config('lock_timeout', $1, true)", [
      `${lockTimeoutMs}ms`,
    ]);

    const { rows } = await client.query(
      `SELECT id, name FROM professionals
       WHERE currently_on_duty AND shift_id = $1
       ORDER BY id FOR UPDATE`,
      [shiftId],
    );
    await request.afterRead?.(rows);

    const seenActive = rows.length;
    if (seenActive <= minOnDuty || !rows.some((row) => row.id === doctorId)) {
      await client.query("ROLLBACK");
      return { removed: false, reason: "rule_refused", seenActive };
    }

    await client.query(
      "UPDATE professionals SET currently_on_duty = false WHERE id = $1",
      [doctorId],
    );
    await client.query("COMMIT");
    return { removed: true, reason: "committed", seenActive };
  } catch (error) {
    await rollbackKeeping(client, error);
    throw error;
  }
}
