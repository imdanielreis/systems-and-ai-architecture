export function createRateLimitHook(
  limiter,
  allowEndpoints = ["/health", "/ready", "/metrics"],
) {
  return {
    async processRequest(request, reply) {
      if (allowEndpoints.includes(request.url.split("?")[0])) {
        return;
      }

      const { allowed, remaining, retryAfterMs } = await limiter.getPermission(
        request.ip,
      );

      reply.header("x-ratelimit-remaining", remaining);

      if (allowed) {
        return;
      }

      const retrySeconds = Math.ceil(retryAfterMs / 1000);

      reply.headers({
        "retry-after": retrySeconds,
      });

      reply.code(429);

      return reply.send({
        message:
          "Seu limite foi atingido, tente novamente em " +
          retrySeconds +
          " segundo(s)",
      });
    },
  };
}
