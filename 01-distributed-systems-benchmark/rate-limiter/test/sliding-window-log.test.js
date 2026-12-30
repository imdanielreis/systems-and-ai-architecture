import { createSlidingWindowLog } from "../infra/sliding-window-log.js";
import { createFakeClock } from "../infra/clock.js";
import assert from "node:assert/strict";
import test, { beforeEach, describe } from "node:test";

describe("Rate Limiter - pattern: Sliding Window Log", () => {
  const LIMIT = 3;
  const WINDOW_MS = 1000;

  let clock;
  let slidingWindow;
  let get;

  function fillWindow() {
    for (let i = 0; i < LIMIT; i++) {
      get();
    }
  }

  beforeEach(() => {
    clock = createFakeClock();
    slidingWindow = createSlidingWindowLog(LIMIT, WINDOW_MS, clock);
    get = () => slidingWindow.getPermission("a");
  });

  test("Consome todas as requisições permitidas na janela", () => {
    for (let i = 1; i <= LIMIT; i++) {
      assert.equal(get().remaining, LIMIT - i);
    }
  });

  test("Bloqueia ao atingir o limite e informa o tempo de espera", () => {
    fillWindow();

    const res = get();
    assert.equal(res.allowed, false);
    assert.equal(res.remaining, 0);
    assert.equal(res.retryAfterMs, WINDOW_MS);
  });

  test("Não registra requisições negadas no log", () => {
    fillWindow();

    clock.advance(500);
    const res = get();
    assert.equal(res.allowed, false);
    assert.equal(res.remaining, 0);
    assert.equal(res.retryAfterMs, 500);

    clock.advance(500);
    const resTwo = get();
    assert.equal(resTwo.allowed, true);
    assert.equal(resTwo.remaining, 2);
    assert.equal(resTwo.retryAfterMs, 0);
  });

  test("Expira cada requisição individualmente conforme a janela desliza", () => {
    assert.deepEqual(get(), { allowed: true, remaining: 2, retryAfterMs: 0 });

    clock.advance(400);
    assert.deepEqual(get(), { allowed: true, remaining: 1, retryAfterMs: 0 });

    clock.advance(400);
    assert.deepEqual(get(), {
      allowed: true,
      remaining: 0,
      retryAfterMs: 0,
    });

    clock.advance(100);
    assert.deepEqual(get(), {
      allowed: false,
      remaining: 0,
      retryAfterMs: 100,
    });

    clock.advance(100);
    assert.deepEqual(get(), { allowed: true, remaining: 0, retryAfterMs: 0 });

    assert.deepEqual(get(), {
      allowed: false,
      remaining: 0,
      retryAfterMs: 400,
    });
  });

  test("Mantém janelas independentes por chave", () => {
    fillWindow();

    assert.deepEqual(get(), {
      allowed: false,
      remaining: 0,
      retryAfterMs: 1000,
    });

    assert.deepEqual(slidingWindow.getPermission("b"), {
      allowed: true,
      remaining: 2,
      retryAfterMs: 0,
    });
  });

  test("Rejeita valores não positivos, não inteiros ou não finitos", () => {
    for (const value of [0, -1, Infinity, NaN, 1.5]) {
      assert.throws(() => createSlidingWindowLog(value, 1), /limit/);
      assert.throws(() => createSlidingWindowLog(1, value), /windowMs/);
    }
  });

  test("Libera a janela exatamente no instante de expiração", () => {
    fillWindow();
    clock.advance(WINDOW_MS - 1);

    assert.deepEqual(get(), { allowed: false, remaining: 0, retryAfterMs: 1 });

    clock.advance(1);
    assert.deepEqual(get(), {
      allowed: true,
      remaining: LIMIT - 1,
      retryAfterMs: 0,
    });
  });

  test("Arredonda a espera fracionária para o próximo milissegundo", () => {
    fillWindow();
    clock.advance(WINDOW_MS - 0.5);

    assert.deepEqual(get(), { allowed: false, remaining: 0, retryAfterMs: 1 });
  });

  test("Preserva os registros válidos de uma janela parcialmente expirada", () => {
    get();
    clock.advance(200);
    get();
    clock.advance(300);
    get();

    clock.advance(700);
    assert.deepEqual(get(), { allowed: true, remaining: 1, retryAfterMs: 0 });
    assert.equal(get().allowed, true);
    assert.equal(get().retryAfterMs, 300);
  });

  test("Remove no máximo 16 logs inativos por requisição", (t) => {
    const idleKeys = Array.from({ length: 17 }, () => Symbol());
    for (const key of idleKeys) slidingWindow.getPermission(key);

    clock.advance(WINDOW_MS);
    const spy = t.mock.method(Map.prototype, "delete");
    const removed = () =>
      spy.mock.calls.filter(
        (call) => call.result && idleKeys.includes(call.arguments[0]),
      ).length;

    get();
    assert.equal(removed(), 16);
    get();
    assert.equal(removed(), 17);
  });

  test("Uma recusa não altera a ordem de limpeza dos logs", (t) => {
    const oldest = Symbol();
    const active = Symbol();
    const limiter = createSlidingWindowLog(1, WINDOW_MS, clock);

    limiter.getPermission(oldest);
    clock.advance(400);
    limiter.getPermission(active);
    clock.advance(100);
    assert.equal(limiter.getPermission(oldest).allowed, false);

    clock.advance(500);
    const spy = t.mock.method(Map.prototype, "delete");
    limiter.getPermission("c");

    assert.ok(spy.mock.calls.some(
      (call) => call.arguments[0] === oldest && call.result,
    ));
    assert.equal(limiter.getPermission(active).retryAfterMs, 400);
  });
});
