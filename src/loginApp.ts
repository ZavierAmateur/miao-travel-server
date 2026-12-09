import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import {
  registerAuthRoutes,
  type AuthRouteOptions,
} from "./routes/authRoutes.js";
export async function buildLoginApp(
  options: AuthRouteOptions & { jwtSecret: string; logger?: boolean },
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger
      ? { redact: ["req.headers.authorization", "req.body.code"] }
      : false,
    bodyLimit: 16384,
  });
  await app.register(jwt, {
    secret: options.jwtSecret,
    sign: { algorithm: "HS256" },
    verify: { algorithms: ["HS256"] },
  });
  app.setErrorHandler((error, request, reply) => {
    const failure = error as { name?: string; statusCode?: number };
    request.log.warn({ errorName: failure.name }, "login request rejected");
    return reply
      .code(
        failure.statusCode && failure.statusCode < 500
          ? failure.statusCode
          : 500,
      )
      .send({ code: "INTERNAL" });
  });
  app.get("/health", (_request, reply) =>
    reply.send({
      status: "ok",
      service: "miao-user-rebuild",
      capabilities: ["login"],
    }),
  );
  registerAuthRoutes(app, options);
  await app.ready();
  return app;
}
