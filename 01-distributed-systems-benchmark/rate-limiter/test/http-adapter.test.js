import Fastify from "fastify";
import { createRateLimitHook } from "../infra/http-adapter.js";
import { createTokenBucket } from "../infra/token-bucket.js";
import { createFakeClock } from "../infra/clock.js";
import assert from "node:assert/strict";
import test, { beforeEach, afterEach, describe } from "node:test";

describe("Rate Limiter - HTTP Adapter", () => {
  const BURST = 3;
  const REFILL_RATE = 0.1;
  const WAIT_ONE_TOKEN_MS = Math.ceil(1000 / REFILL_RATE);
  const WAIT_ONE_TOKEN_SECONDS = Math.ceil(WAIT_ONE_TOKEN_MS / 1000);

  let clock;
  let bucket;
  let app;
  let get;

  async function drainBucket() {
    for (let i = 0; i < BURST; i++) {
      await get();
    }
  }

  beforeEach(() => {
    clock = createFakeClock();
    bucket = createTokenBucket(BURST, REFILL_RATE, clock);

    const rateLimitHook = createRateLimitHook(bucket);

    app = Fastify();

    app.addHook("onRequest", rateLimitHook.processRequest);
    app.get("/*", async () => "ok");

    get = (url = "/", ip = "192.168.0.1") =>
      app.inject({
        method: "GET",
        url,
        remoteAddress: ip,
      });
  });

  afterEach(async () => {
    await app.close();
  });

  test("Permite o acesso enquanto houver tokens disponíveis", async () => {
    for (let i = 1; i <= BURST; i++) {
      const res = await get();

      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["x-ratelimit-remaining"], String(BURST - i));
    }
  });

  test("Retorna 429 quando todos os tokens forem consumidos", async () => {
    await drainBucket();

    const res = await get();

    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["x-ratelimit-remaining"], "0");
    assert.equal(res.headers["retry-after"], String(WAIT_ONE_TOKEN_SECONDS));
  });

  test("Outro IP possui um bucket independente", async () => {
    await drainBucket();

    const blocked = await get();
    const allowed = await get("/", "192.168.0.2");

    assert.equal(blocked.statusCode, 429);
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.headers["x-ratelimit-remaining"], String(BURST - 1));
  });

  test("Permite acesso aos endpoints de monitoramento mesmo com o bucket vazio", async () => {
    await drainBucket();

    const endpoints = ["/health", "/ready", "/metrics"];

    for (const endpoint of endpoints) {
      const res = await get(endpoint);

      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["x-ratelimit-remaining"], undefined);
    }
  });

  test("Ignora query params nos endpoints de monitoramento", async () => {
    await drainBucket();

    const res = await get("/health?check=true");

    assert.equal(res.statusCode, 200);
  });

  test("Endpoints de monitoramento não consomem tokens", async () => {
    await get("/health");
    await get("/ready");
    await get("/metrics");

    const res = await get();

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-ratelimit-remaining"], String(BURST - 1));
  });

  test("Avança metade do tempo necessário para um token", async () => {
    await drainBucket();

    clock.advance(WAIT_ONE_TOKEN_MS / 2);

    const res = await get();

    assert.equal(res.statusCode, 429);
    assert.equal(
      res.headers["retry-after"],
      String(WAIT_ONE_TOKEN_SECONDS / 2),
    );
  });

  test("Arredonda o retry-after para o próximo segundo", async () => {
    await drainBucket();

    clock.advance(WAIT_ONE_TOKEN_MS - 1);

    const res = await get();

    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["retry-after"], "1");
  });

  test("Permite o acesso após completar o tempo de reposição", async () => {
    await drainBucket();

    clock.advance(WAIT_ONE_TOKEN_MS);

    const res = await get();

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-ratelimit-remaining"], "0");
    assert.equal(res.headers["retry-after"], undefined);
  });

  test("Suporta limitadores assíncronos", async () => {
    const getPermission = bucket.getPermission;

    bucket.getPermission = async (ip) => getPermission(ip);

    const allowed = await get();

    assert.equal(allowed.statusCode, 200);

    await drainBucket();

    const blocked = await get();

    assert.equal(blocked.statusCode, 429);
    assert.equal(
      blocked.headers["retry-after"],
      String(WAIT_ONE_TOKEN_SECONDS),
    );
  });
});
