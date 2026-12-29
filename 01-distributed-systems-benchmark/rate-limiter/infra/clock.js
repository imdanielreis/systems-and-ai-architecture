import { performance } from "node:perf_hooks";

export const monotonicClock = {
  nowMs: () => performance.now(),
};

export function createFakeClock(initialMs = 0) {
  let current = initialMs;
  return {
    nowMs: () => current,
    advance(ms) {
      if (ms < 0) throw new RangeError("advance ms must be >= 0");
      current += ms;
    },
    set(ms) {
      current = ms;
    },
  };
}
