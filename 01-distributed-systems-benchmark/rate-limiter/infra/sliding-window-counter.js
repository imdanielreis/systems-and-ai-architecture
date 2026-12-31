import { monotonicClock } from "./clock.js";

const MAX_COUNTERS_TO_REMOVE_PER_REQUEST = 16;

export function createSlidingWindowCounter(
  limit,
  windowMs,
  clock = monotonicClock,
) {
  if (!Number.isInteger(limit) || limit <= 0)
    throw new RangeError("limit must be greater than zero");

  if (!Number.isInteger(windowMs) || windowMs <= 0)
    throw new RangeError("windowMs must be greater than zero");

  const counters = new Map();

  function removeIdleCounters(currentWindowId) {
    let removed = 0;

    for (const [key, entry] of counters) {
      if (currentWindowId - entry.windowId < 2) break;

      counters.delete(key);

      if (++removed === MAX_COUNTERS_TO_REMOVE_PER_REQUEST) break;
    }
  }

  return {
    getPermission(key) {
      const nowMs = clock.nowMs();

      const currentWindowId = Math.floor(nowMs / windowMs);
      const elapsedInWindowMs = nowMs - currentWindowId * windowMs;

      removeIdleCounters(currentWindowId);

      const entry = counters.get(key);
      let currentCount = 0;
      let previousCount = 0;

      if (entry?.windowId === currentWindowId) {
        currentCount = entry.currentCount;
        previousCount = entry.previousCount;
      } else if (entry?.windowId === currentWindowId - 1) {
        previousCount = entry.currentCount;
      }

      const remainingWindowMs = windowMs - elapsedInWindowMs;
      const weightedPrevious = previousCount * remainingWindowMs;
      const availableSlots =
        limit - currentCount - Math.ceil(weightedPrevious / windowMs);

      if (availableSlots > 0) {
        counters.delete(key);
        counters.set(key, {
          windowId: currentWindowId,
          currentCount: currentCount + 1,
          previousCount,
        });

        return { allowed: true, remaining: availableSlots - 1, retryAfterMs: 0 };
      }

      let retryAfterMs;
      if (currentCount >= limit) {
        // Na virada, a janela cheia ainda tem peso de 100%.
        retryAfterMs = remainingWindowMs + windowMs / currentCount;
      } else {
        // O peso anterior precisa cair o suficiente para caber mais um pedido.
        const maxPreviousCount = limit - currentCount - 1;
        retryAfterMs =
          (weightedPrevious - maxPreviousCount * windowMs) / previousCount;
      }

      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.ceil(retryAfterMs),
      };
    },
  };
}
