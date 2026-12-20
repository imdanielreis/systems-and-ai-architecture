import { setTimeout as sleep } from "node:timers/promises";

export function reject(domainStatus) {
  throw Object.assign(new Error(domainStatus), {
    domainStatus,
    code: domainStatus,
  });
}

export function validate({ from, to, cents }) {
  if (
    ![from, to, cents].every((n) => Number.isSafeInteger(n) && n > 0) ||
    from === to ||
    Math.max(from, to) > 2147483647 ||
    cents > 999999999999
  ) {
    reject("INVALID_TRANSFER");
  }
}

export async function pause({ thinkTimeMs = 100, afterFirstLock }, attempt) {
  if (attempt === 0) await afterFirstLock?.();
  if (thinkTimeMs) await sleep(thinkTimeMs);
}
