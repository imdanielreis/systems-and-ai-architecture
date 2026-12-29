import { monotonicClock } from "./clock.js";

export function tokenBucket(burst, refillRate, clock = monotonicClock) {
  const mapRequests = new Map();

  return {
    getPermission(ip) {
      const clockNow = clock.nowMs();

      const findIpResult = mapRequests.get(ip);

      if (findIpResult == undefined) {
        const currentTokens = burst - 1;

        mapRequests.set(ip, {
          currentTokens: currentTokens,
          timestamp: clockNow,
        });

        return {
          allowed: true,
          remaining: currentTokens,
          retryAfterMs: 0,
        };
      }

      const { currentTokens, timestamp } = findIpResult;
      const elapsedSec = Math.max(0, (clockNow - timestamp) / 1000);
      const refil = elapsedSec * refillRate;
      const availableTokens = Math.min(refil + currentTokens, burst);
      const remainingAvailableTokens =
        availableTokens >= 1 ? availableTokens - 1 : availableTokens;

      mapRequests.set(ip, {
        currentTokens: remainingAvailableTokens,
        timestamp: clockNow,
      });

      const allowed = availableTokens >= 1;
      const retryAfterMs = allowed
        ? 0
        : Math.ceil(((1 - availableTokens) / refillRate) * 1000);

      return {
        allowed: allowed,
        remaining: Math.floor(remainingAvailableTokens),
        retryAfterMs: retryAfterMs,
      };
    },
  };
}
