import { setTimeout as sleep } from "node:timers/promises";
import { runWithRetry } from "./retry-helper.js";

function reject(domainStatus) {
  throw Object.assign(new Error(domainStatus), { domainStatus, code: domainStatus });
}

async function applyDelta(client, id, cents, conditional = false) {
  const result = await client.query(
    `UPDATE accounts SET balance = balance + $1::numeric / 100
     WHERE id = $2${conditional ? " AND balance + $1::numeric / 100 >= 0" : ""}`,
    [cents, id],
  );
  if (result.rowCount === 1) return;
  if (conditional) {
    const existing = await client.query("SELECT id FROM accounts WHERE id = $1", [id]);
    if (existing.rowCount) reject("INSUFFICIENT_FUNDS");
  }
  reject("ACCOUNT_NOT_FOUND");
}

async function lockAccounts(client, ids) {
  const { rows } = await client.query(
    `SELECT id, (balance * 100)::bigint AS cents
     FROM accounts WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  if (rows.length !== ids.length) reject("ACCOUNT_NOT_FOUND");
  return rows;
}

export async function transfer(client, request, options = {}) {
  const { from, to, cents } = request;
  const {
    strategy = "single", ordered = true, skipAppBalanceCheck = false,
    thinkTimeMs = 100, afterFirstLock,
  } = options;
  const started = performance.now();
  const run = async (attempt) => {
    if (![from, to, cents].every((n) => Number.isSafeInteger(n) && n > 0) ||
        from === to || Math.max(from, to) > 2147483647 || cents > 999999999999) {
      reject("INVALID_TRANSFER");
    }
    const pause = async () => {
      if (attempt === 0) await afterFirstLock?.();
      if (thinkTimeMs) await sleep(thinkTimeMs);
    };
    const ids = [from, to];
    if (ordered) ids.sort((a, b) => a - b);

    if (strategy === "basic" || strategy === "conditional") {
      for (const id of ids) {
        await applyDelta(client, id, id === from ? -cents : cents, strategy === "conditional");
        if (id === ids[0]) await pause();
      }
      return;
    }

    let rows;
    if (strategy === "separate") {
      rows = await lockAccounts(client, [ids[0]]);
      await pause();
      rows.push(...await lockAccounts(client, [ids[1]]));
    } else if (strategy === "single") {
      rows = await lockAccounts(client, ids);
    } else {
      throw new Error("Estratégia desconhecida.");
    }
    const source = rows.find((row) => row.id === from);
    if (!skipAppBalanceCheck && Number(source.cents) < cents) reject("INSUFFICIENT_FUNDS");
    if (strategy === "single") await pause();
    await applyDelta(client, from, -cents);
    await applyDelta(client, to, cents);
  };

  const result = await runWithRetry(client, run, options);
  return {
    ...request, ...result,
    deadlocks: result.events.filter((event) => event.code === "40P01").length,
    elapsedMs: Math.round(performance.now() - started),
  };
}
