import { monotonicClock } from "./clock.js";

const MAX_LOGS_TO_REMOVE_PER_REQUEST = 16;

export function createSlidingWindowLog(
  limit,
  windowMs,
  clock = monotonicClock,
) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be greater than zero");
  }

  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new RangeError("windowMs must be greater than zero");
  }

  const requestLogs = new Map();

  function removeIdleLogs(windowStartMs) {
    let removed = 0;

    for (const [key, entry] of requestLogs) {
      const lastRequestMs = entry.queue[entry.queue.length - 1];
      if (lastRequestMs > windowStartMs) break;

      requestLogs.delete(key);

      if (++removed === MAX_LOGS_TO_REMOVE_PER_REQUEST) break;
    }
  }

  return {
    getPermission(key) {
      const nowMs = clock.nowMs();
      const windowStartMs = nowMs - windowMs;

      removeIdleLogs(windowStartMs);

      const { queue } = requestLogs.get(key) ?? {
        queue: [],
      };

      let firstValidIndex = 0;

      while (
        firstValidIndex < queue.length &&
        queue[firstValidIndex] <= windowStartMs
      ) {
        firstValidIndex++;
      }

      if (firstValidIndex > 0) {
        queue.splice(0, firstValidIndex);
      }

      const allowed = queue.length < limit;

      if (allowed) {
        queue.push(nowMs);

        requestLogs.delete(key);

        requestLogs.set(key, { queue });
      }

      return {
        allowed,
        remaining: limit - queue.length,
        retryAfterMs: allowed
          ? 0
          : Math.ceil(Math.max(0, queue[0] + windowMs - nowMs)),
      };
    },
  };
}
