import { monotonicClock } from "./clock.js";

const MAX_BUCKETS_TO_REMOVE_PER_REQUEST = 16;
const TOKEN_UNIT = 1_000_000n;

export function createTokenBucket(burst, refillRate, clock = monotonicClock) {
  if (!Number.isFinite(burst) || burst <= 0) {
    throw new RangeError("burst must be greater than zero");
  }

  if (!Number.isFinite(refillRate) || refillRate <= 0) {
    throw new RangeError("refillRate must be greater than zero");
  }

  const buckets = new Map();

  const tokensPerMs = BigInt(Math.round(refillRate * 1000));
  const bucketCapacity = BigInt(burst) * TOKEN_UNIT;

  if (tokensPerMs === 0n) {
    throw new RangeError("refillRate is too small");
  }

  function removeIdleBuckets(nowMs) {
    let removed = 0;

    for (const [key, bucket] of buckets) {
      if ((nowMs - bucket.lastRefillMs) * tokensPerMs < bucketCapacity) break;

      buckets.delete(key);

      if (++removed === MAX_BUCKETS_TO_REMOVE_PER_REQUEST) break;
    }
  }

  return {
    getPermission(key) {
      const nowMs = BigInt(Math.floor(clock.nowMs()));

      removeIdleBuckets(nowMs);

      const { currentTokens, lastRefillMs } = buckets.get(key) ?? {
        currentTokens: bucketCapacity,
        lastRefillMs: nowMs,
      };

      const timeSinceLastRefillMs =
        nowMs > lastRefillMs ? nowMs - lastRefillMs : 0n;

      const tokensToRefill = timeSinceLastRefillMs * tokensPerMs;
      const tokensAfterRefill = currentTokens + tokensToRefill;

      const availableTokens =
        tokensAfterRefill > bucketCapacity ? bucketCapacity : tokensAfterRefill;

      const allowed = availableTokens >= TOKEN_UNIT;

      const remainingTokens = allowed
        ? availableTokens - TOKEN_UNIT
        : availableTokens;

      buckets.delete(key);

      buckets.set(key, {
        currentTokens: remainingTokens,
        lastRefillMs: nowMs,
      });

      const missingTokens = allowed ? 0n : TOKEN_UNIT - remainingTokens;

      const retryAfterMs = (missingTokens + tokensPerMs - 1n) / tokensPerMs;

      return {
        allowed,
        remaining: Number(remainingTokens / TOKEN_UNIT),
        retryAfterMs: Number(retryAfterMs),
      };
    },
  };
}
