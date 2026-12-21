export function createSignal() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function rollbackKeeping(client, error) {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    error.rollbackError = rollbackError;
  }
}
