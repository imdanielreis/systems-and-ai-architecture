import { createFakeClock } from "./clock.js";
import { createTokenBucket } from "./token-bucket.js";
import { createSlidingWindowLog } from "./sliding-window-log.js";
import { createSlidingWindowCounter } from "./sliding-window-counter.js";

export const algorithms = [
  {
    id: "token-bucket",
    name: "Token Bucket",
    make: (n, ms, clock) => createTokenBucket(n, (n * 1000) / ms, clock),
  },
  {
    id: "sliding-window-log",
    name: "Sliding Window Log",
    make: createSlidingWindowLog,
  },
  {
    id: "sliding-window-counter",
    name: "Sliding Window Counter",
    make: createSlidingWindowCounter,
  },
];

export function burst(limit, windowMs, first = 0.9, second = 1) {
  return Array.from({ length: limit * 2 }, (_, i) =>
    Math.floor(windowMs * (i < limit ? first : second)),
  );
}

export const presets = {
  elevator: {
    label: "Crachá do Bruno",
    limit: 3,
    windowMs: 10000,
    times: [0, 4000, 8000, 9000, 10000, 10000],
  },
  boundary: {
    label: "Rajada na virada",
    limit: 5,
    windowMs: 1000,
    times: burst(5, 1000),
  },
  early: {
    label: "Rajada inicial",
    limit: 5,
    windowMs: 1000,
    times: burst(5, 1000, 0, 1.5),
  },
  late: {
    label: "Rajada tardia",
    limit: 5,
    windowMs: 1000,
    times: burst(5, 1000, 0.9, 1.5),
  },
};

export function simulate({ id, name, make }, { limit, windowMs, times }) {
  const clock = createFakeClock();
  const limiter = make(limit, windowMs, clock);
  const steps = times.map((atMs) => {
    clock.set(atMs);
    return { atMs, ...limiter.getPermission("client-a") };
  });
  const allowed = steps.filter((s) => s.allowed).length;
  return { id, name, allowed, denied: steps.length - allowed, steps };
}
