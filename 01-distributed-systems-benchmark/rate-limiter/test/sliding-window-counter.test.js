import { createSlidingWindowCounter } from "../infra/sliding-window-counter.js";
import { createFakeClock } from "../infra/clock.js";
import assert from "node:assert/strict";
import test, { beforeEach, describe } from "node:test";

describe("Rate Limiter - pattern: Sliding Window Counter", () => {
  const LIMIT = 3;
  const WINDOW_MS = 1000;

  let clock;
  let slidingWindowCounter;
  let get;

  function fillWindow() {
    for (let i = 0; i < LIMIT; i++) {
      get();
    }
  }

  beforeEach(() => {
    clock = createFakeClock();
    slidingWindowCounter = createSlidingWindowCounter(LIMIT, WINDOW_MS, clock);
    get = () => slidingWindowCounter.getPermission("a");
  });

  test("Consome todas as requisições permitidas na janela", () => {
    for (let i = 1; i <= LIMIT; i++) {
      assert.equal(get().remaining, LIMIT - i);
    }
  });

  test("Bloqueia ao atingir o limite e informa o tempo de espera", () => {
    fillWindow();

    clock.advance(1200);
    const res = get();
    assert.equal(res.allowed, false);
    assert.equal(res.remaining, 0);
    assert.equal(res.retryAfterMs, 134);

    clock.advance(134);
    assert.deepEqual(get(), {
      allowed: true,
      remaining: 0,
      retryAfterMs: 0,
    });
  });

  test("Salto de 2 ou mais janelas zera os contadores", () => {
    fillWindow();

    clock.advance(2000);
    const res = get();
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 2);
    assert.equal(res.retryAfterMs, 0);
  });

  test("Mantém janelas independentes por chave", () => {
    fillWindow();

    assert.deepEqual(get(), {
      allowed: false,
      remaining: 0,
      retryAfterMs: 1334,
    });

    assert.deepEqual(slidingWindowCounter.getPermission("b"), {
      allowed: true,
      remaining: 2,
      retryAfterMs: 0,
    });
  });

  test("Rejeita valores não positivos, não inteiros ou não finitos", () => {
    for (const value of [0, -1, Infinity, NaN, 1.5]) {
      assert.throws(() => createSlidingWindowCounter(value, 1), /limit/);
      assert.throws(() => createSlidingWindowCounter(1, value), /windowMs/);
    }
  });

  test("Libera a primeira vaga no tempo informado mesmo após a virada", () => {
    fillWindow();
    const blocked = get();
    assert.equal(blocked.retryAfterMs, 1334);

    clock.advance(WINDOW_MS);
    assert.equal(get().retryAfterMs, 334);

    clock.advance(blocked.retryAfterMs - WINDOW_MS - 1);
    assert.deepEqual(get(), { allowed: false, remaining: 0, retryAfterMs: 1 });

    clock.advance(1);
    assert.deepEqual(get(), { allowed: true, remaining: 0, retryAfterMs: 0 });
  });

  test("Não acrescenta um milissegundo quando a espera já é inteira", () => {
    for (const limit of [20, 25, 40, 50, 100]) {
      const clock = createFakeClock();
      const counter = createSlidingWindowCounter(limit, WINDOW_MS, clock);
      for (let i = 0; i < limit; i++) counter.getPermission("a");

      clock.advance(WINDOW_MS);
      const wait = WINDOW_MS / limit;
      assert.equal(counter.getPermission("a").retryAfterMs, wait);

      clock.advance(wait);
      assert.equal(counter.getPermission("a").allowed, true);
    }
  });

  test("Combina as duas janelas sem contabilizar recusas consecutivas", () => {
    fillWindow();
    clock.advance(1500);
    assert.deepEqual(get(), { allowed: true, remaining: 0, retryAfterMs: 0 });

    for (let i = 0; i < 5; i++) {
      assert.deepEqual(get(), {
        allowed: false,
        remaining: 0,
        retryAfterMs: 167,
      });
    }

    clock.advance(167);
    assert.equal(get().allowed, true);
  });

  test("Com limite de um, aguarda o peso anterior chegar a zero", () => {
    const counter = createSlidingWindowCounter(1, WINDOW_MS, clock);
    clock.advance(750.5);
    assert.equal(counter.getPermission("a").allowed, true);
    assert.equal(counter.getPermission("a").retryAfterMs, 1250);

    clock.advance(1249);
    assert.equal(counter.getPermission("a").retryAfterMs, 1);
    clock.advance(1);
    assert.equal(counter.getPermission("a").allowed, true);
  });

  test("Uma recusa não reposiciona a chave nem impede a limpeza", (t) => {
    const counter = createSlidingWindowCounter(1, WINDOW_MS, clock);
    const idle = Symbol();
    const active = Symbol();
    counter.getPermission(idle);
    clock.advance(WINDOW_MS);
    counter.getPermission(active);
    assert.equal(counter.getPermission(idle).allowed, false);

    const spy = t.mock.method(Map.prototype, "delete");
    clock.advance(WINDOW_MS);
    counter.getPermission("c");

    const removed = spy.mock.calls.filter((call) => call.result);
    assert.ok(removed.some((call) => call.arguments[0] === idle));
    assert.equal(counter.getPermission(active).allowed, false);
  });

  test("Remove até 16 contadores por chamada e remove o restante na próxima", (t) => {
    const keys = Array.from({ length: 17 }, () => Symbol());
    for (const key of keys) slidingWindowCounter.getPermission(key);

    const spy = t.mock.method(Map.prototype, "delete");
    clock.advance(2 * WINDOW_MS);
    get();
    const removed = spy.mock.calls.filter(
      (call) => call.result && keys.includes(call.arguments[0]),
    );
    assert.equal(removed.length, 16);

    get();
    const lastKey = keys[16];
    assert.ok(
      spy.mock.calls.some(
        (call) => call.result && call.arguments[0] === lastKey,
      ),
    );
  });
});
