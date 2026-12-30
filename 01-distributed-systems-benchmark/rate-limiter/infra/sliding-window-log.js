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

  const logs = new Map();

  function removeIdleLogs(windowStart) {
    let removed = 0;

    for (const [key, entry] of logs) {
      const lastTimestamp = entry.queue[entry.queue.length - 1];
      if (lastTimestamp > windowStart) break;

      logs.delete(key);

      if (++removed === MAX_LOGS_TO_REMOVE_PER_REQUEST) break;
    }
  }

  return {
    getPermission(key) {
      const nowMs = clock.nowMs();
      const windowStart = nowMs - windowMs;

      removeIdleLogs(windowStart);

      const { queue } = logs.get(key) ?? {
        queue: [],
      };

      let firstValid = 0;

      while (firstValid < queue.length && queue[firstValid] <= windowStart) {
        firstValid++;
      }

      const newQueue = queue.slice(firstValid);
      const allowed = newQueue.length < limit;

      if (allowed) {
        newQueue.push(nowMs);

        logs.delete(key);

        logs.set(key, {
          queue: newQueue,
        });
      }

      return {
        allowed,
        remaining: allowed ? limit - newQueue.length : 0,
        retryAfterMs: allowed
          ? 0
          : Math.ceil(Math.max(0, newQueue[0] + windowMs - nowMs)),
      };
    },
  };
}
