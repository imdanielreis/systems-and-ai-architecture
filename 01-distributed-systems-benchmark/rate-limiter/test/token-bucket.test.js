import { createTokenBucket } from "../infra/token-bucket.js";
import { createFakeClock } from "../infra/clock.js";
import assert from "node:assert/strict";
import test, { beforeEach, describe } from "node:test";

describe("Rate Limiter - pattern: Token Bucket", () => {
  const BURST = 2;
  const REFILL_RATE = 2;
  const WAIT_ONE_TOKEN_MS = Math.ceil(1000 / REFILL_RATE);

  let clock;
  let bucket;
  let get;

  function drainBucket() {
    for (let i = 0; i < BURST; i++) {
      get();
    }
  }

  beforeEach(() => {
    clock = createFakeClock();
    bucket = createTokenBucket(BURST, REFILL_RATE, clock);
    get = () => bucket.getPermission("a");
  });

  test("Consome todos os tokens disponíveis do burst", () => {
    for (let i = 1; i <= BURST; i++) {
      assert.equal(get().remaining, BURST - i);
    }
  });

  test("Bucket vazio, precisa esperar o tempo de 1 token, não permitindo o acesso", () => {
    drainBucket();
    const res = get();
    assert.equal(res.allowed, false);
    assert.equal(res.remaining, 0);
    assert.equal(res.retryAfterMs, WAIT_ONE_TOKEN_MS);
  });

  test("Outro IP possui um bucket independente", () => {
    drainBucket();
    assert.equal(get().allowed, false);
    assert.equal(bucket.getPermission("b").allowed, true);
  });

  test("Avança metade do tempo necessário para um token", () => {
    drainBucket();
    clock.advance(WAIT_ONE_TOKEN_MS / 2);
    const res = get();
    assert.equal(res.allowed, false);
    assert.equal(res.remaining, 0);
    assert.equal(res.retryAfterMs, WAIT_ONE_TOKEN_MS / 2);
  });

  test("Completa o tempo de reposição", () => {
    drainBucket();
    clock.advance(WAIT_ONE_TOKEN_MS);
    assert.equal(get().allowed, true);
  });

  test("Garante que a reposição respeita o burst máximo", () => {
    drainBucket();
    clock.advance(WAIT_ONE_TOKEN_MS * 10);
    assert.equal(get().remaining, BURST - 1);
  });

  test("Rejeita valores não positivos ou não finitos", () => {
    for (const value of [0, -1, Infinity, NaN]) {
      assert.throws(() => createTokenBucket(value, 1), /burst/);
      assert.throws(() => createTokenBucket(1, value), /refillRate/);
    }
  });

  test("Preserva frações de token mesmo com tentativas negadas a cada segundo", () => {
    const clock = createFakeClock();
    const bucket = createTokenBucket(1, 0.1, clock);
    bucket.getPermission("a");

    for (let second = 1; second <= 10; second++) {
      clock.advance(1000);
      assert.deepEqual(bucket.getPermission("a"), {
        allowed: second === 10,
        remaining: 0,
        retryAfterMs: (10 - second) * 1000,
      });
    }
  });

  test("Remove até 16 buckets inativos por requisição e preserva os ativos", (t) => {
    const clock = createFakeClock();
    const bucket = createTokenBucket(2, 1, clock);
    const idle = Array.from({ length: 17 }, () => Symbol());
    bucket.getPermission("ativo");
    for (const key of idle) bucket.getPermission(key);
    clock.advance(1500);
    bucket.getPermission("ativo");
    bucket.getPermission("ativo");

    // Observa as remoções sem expor o Map na API do limiter.
    const spy = t.mock.method(Map.prototype, "delete");
    const removed = () =>
      spy.mock.calls.filter(
        (call) => idle.includes(call.arguments[0]) && call.result,
      ).length;

    clock.advance(500);
    assert.equal(bucket.getPermission("ativo").allowed, false);
    assert.equal(removed(), 16);
    bucket.getPermission("outro");
    assert.equal(removed(), 17);
  });
});
