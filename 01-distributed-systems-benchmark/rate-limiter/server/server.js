import Fastify from "fastify";
import { createTokenBucket } from "../infra/token-bucket.js";
import { createRateLimitHook } from "../infra/http-adapter.js";
import { createSlidingWindowLog } from "../infra/sliding-window-log.js";
import { createSlidingWindowCounter } from "../infra/sliding-window-counter.js";

const fastify = Fastify({
  logger: true,
});

// const limiter = createTokenBucket(3, 0.1);
// const limiter = createSlidingWindowLog(3, 10_000);
const limiter = createSlidingWindowCounter(3, 10_000);
const rateLimitHook = createRateLimitHook(limiter);

fastify.addHook("onRequest", rateLimitHook.processRequest);

fastify.get("/", function (request, reply) {
  reply.code(200);
  reply.send({ message: "parabéns, vc foi aceito aqui" });
});

fastify.get("/health", function (request, reply) {
  reply.code(200);
  reply.send({ message: "parabéns, vc foi aceito aqui" });
});

fastify.get("/ready", function (request, reply) {
  reply.code(200);
  reply.send({ message: "parabéns, vc foi aceito aqui" });
});

fastify.get("/metrics", function (request, reply) {
  reply.code(200);
  reply.send({ message: "parabéns, vc foi aceito aqui" });
});

fastify.listen({ port: 3000 }, function (err, address) {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
});
