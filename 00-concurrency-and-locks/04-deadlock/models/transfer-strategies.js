import { basic } from "./basic.js";
import { conditional } from "./conditional.js";
import { separate } from "./separate.js";
import { single } from "./single.js";

const models = { basic, conditional, separate, single };

export async function transfer(client, request, options = {}) {
  const { strategy = "single" } = options;
  if (!Object.hasOwn(models, strategy))
    throw new Error("Estratégia desconhecida.");
  const started = performance.now();
  const result = await models[strategy](client, { ...options, ...request });
  return {
    ...request,
    ...result,
    deadlocks: result.events.filter((event) => event.code === "40P01").length,
    elapsedMs: Math.round(performance.now() - started),
  };
}
