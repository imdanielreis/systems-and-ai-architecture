import { reject } from "./transfer-error.js";
import { basic } from "./basic.js";
import { conditional } from "./conditional.js";
import { separate } from "./separate.js";
import { single } from "./single.js";
import { setTimeout as sleep } from "node:timers/promises";
import { runWithRetry } from "./retry-helper.js";

const models = { basic, conditional, separate, single };

export async function transfer(client, request, options = {}) {
  const { from, to, cents } = request;
  const {
    strategy = "single",
    ordered = true,
    skipAppBalanceCheck = false,
    thinkTimeMs = 100,
    afterFirstLock,
  } = options;
  const started = performance.now();
  const run = async (attempt) => {
    if (
      ![from, to, cents].every((n) => Number.isSafeInteger(n) && n > 0) ||
      from === to ||
      Math.max(from, to) > 2147483647 ||
      cents > 999999999999
    ) {
      reject("INVALID_TRANSFER");
    }
    const pause = async () => {
      if (attempt === 0) await afterFirstLock?.();
      if (thinkTimeMs) await sleep(thinkTimeMs);
    };
    if (!Object.hasOwn(models, strategy))
      throw new Error("Estratégia desconhecida.");
    await models[strategy](
      client,
      { from, to, cents, ordered, skipAppBalanceCheck },
      pause,
    );
  };

  const result = await runWithRetry(client, run, options);
  return {
    ...request,
    ...result,
    deadlocks: result.events.filter((event) => event.code === "40P01").length,
    elapsedMs: Math.round(performance.now() - started),
  };
}
