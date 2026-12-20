import { sleep } from "./async-helpers.js";

export async function runWithRetry(
  fn,
  {
    maxRetries = 5,
    baseDelayMs = 5,
    maxDelayMs = 100,
    initialError = null,
  } = {},
) {
  let retries = 0;
  let totalDelayMs = 0;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      if (attempt === 0 && initialError) throw initialError;
      const result = await fn(attempt);
      return { result, retries, totalDelayMs, lastError };
    } catch (error) {
      if (error.code !== "40001" || attempt >= maxRetries) {
        error.retries = retries;
        error.totalDelayMs = totalDelayMs;
        throw error;
      }
      lastError = error;
      retries += 1;
      const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const delayMs = Math.floor(Math.random() * cap);
      totalDelayMs += delayMs;
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
}
