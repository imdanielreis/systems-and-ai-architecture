import { monotonicClock } from "./clock.js";

const MAX_BUCKETS_TO_REMOVE_PER_REQUEST = 16;

export function createTokenBucket(burst, refillRate, clock = monotonicClock) {
  if (!Number.isFinite(burst) || burst <= 0) {
    throw new RangeError("burst must be greater than zero");
  }

  if (!Number.isFinite(refillRate) || refillRate <= 0) {
    throw new RangeError("refillRate must be greater than zero");
  }

  const buckets = new Map();

  const [digits, exponent] = refillRate.toExponential().split("e");
  const units = digits.replace(".", "");
  const scale = units.length - 1 - Number(exponent) + 3;

  const oneToken = 10n ** BigInt(Math.max(0, scale));
  const refillPerMs = BigInt(units) * 10n ** BigInt(Math.max(0, -scale));
  const capacity = BigInt(burst) * oneToken;

  function removeIdleBuckets(nowMs) {
    let removed = 0;

    for (const [key, bucket] of buckets) {
      if ((nowMs - bucket.lastRefillMs) * refillPerMs < capacity) break;

      buckets.delete(key);

      if (++removed === MAX_BUCKETS_TO_REMOVE_PER_REQUEST) break;
    }
  }

  return {
    getPermission(key) {
      const nowMs = BigInt(Math.floor(clock.nowMs()));

      removeIdleBuckets(nowMs);

      const { currentTokens, lastRefillMs } = buckets.get(key) ?? {
        currentTokens: capacity,
        lastRefillMs: nowMs,
      };

      const elapsedMs = nowMs > lastRefillMs ? nowMs - lastRefillMs : 0n;
      const refilled = currentTokens + elapsedMs * refillPerMs;
      const availableTokens = refilled > capacity ? capacity : refilled;
      const allowed = availableTokens >= oneToken;
      const nextTokens = allowed ? availableTokens - oneToken : availableTokens;

      buckets.delete(key);
      buckets.set(key, { currentTokens: nextTokens, lastRefillMs: nowMs });

      return {
        allowed,
        remaining: Number(nextTokens / oneToken),
        retryAfterMs: allowed
          ? 0
          : Number((oneToken - nextTokens + refillPerMs - 1n) / refillPerMs),
      };
    },
  };
}
