import Fastify from "fastify";

const fastify = Fastify({
  logger: true,
});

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

fastify.addHook("onRequest", async (request, reply) => {
  const allowEndpoints = ["/health", "/ready", "/metrics"];

  if (allowEndpoints.includes(request.url.split("?")[0])) {
    return;
  }

  reply.code(429);
  reply.send({
    message: "seu limite foi atingido, tente novamente em alguns minutos",
  });
  return;
});

fastify.listen({ port: 3000 }, function (err, address) {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
});
