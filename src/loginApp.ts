import {registerPublicAnnouncements, type AnnouncementFiles} from "./routes/announcementRoutes.js";
import {AnnouncementService} from "./domain/announcement/AnnouncementService.js";
import type {AnnouncementRepository} from "./domain/announcement/AnnouncementRepository.js";
import {InMemoryAnnouncementRepository} from "./infrastructure/repositories/InMemoryAnnouncementRepository.js";
import {loadCosStorageConfig} from "./config/CosStorageConfig.js";
import {createHmac} from "node:crypto";
import type {RebuildEnvironment} from "./db/RebuildDataTarget.js";
import { registerRebuildAdmin, type RebuildAdminOptions } from "./admin/RebuildAdminRoutes.js";
import {MemoryProfiles,type ProfilesStore} from "./db/profiles.js";
import type {LevelLeaderboardRepository} from "./domain/leaderboard/LevelLeaderboardRepository.js";
import {InMemoryLevelLeaderboardRepository} from "./infrastructure/repositories/InMemoryLevelLeaderboardRepository.js";
import {scheduleLeaderboardUpdates} from "./domain/leaderboard/scheduleLeaderboardUpdates.js";
import {RebuildLeaderboardService} from "./domain/leaderboard/RebuildLeaderboardService.js";
import {registerProfileRoutes} from "./routes/profileRoutes.js";
import {registerLeaderboardRoutes} from "./routes/leaderboardRoutes.js";
import { registerProgressRoutes } from "./routes/progressRoutes.js";
import { registerRunRoutes } from "./routes/runRoutes.js";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import { registerAssetsRoutes } from "./routes/assetsRoutes.js";
import {
  registerAuthRoutes,
  type AuthRouteOptions,
} from "./routes/authRoutes.js";
export async function buildLoginApp(
  options: AuthRouteOptions & { environment?: RebuildEnvironment; jwtSecret: string; logger?: boolean; profiles?:ProfilesStore; leaderboard?:LevelLeaderboardRepository; admin?:RebuildAdminOptions;
    checkPersistence?: () => Promise<void>;
    closePersistence?: () => Promise<void>;
    announcements?: AnnouncementRepository; announcementFiles?: AnnouncementFiles },
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger
      ? { redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]', "req.body.code", "req.body.password"] }
      : false,
    bodyLimit: 16384,
    trustProxy: ["127.0.0.1", "::1"],
  });
  if (options.closePersistence) app.addHook("onClose", options.closePersistence);
  await app.register(jwt, {
    // The historical test key remains valid. Formal signatures have their own context,
    // so accidentally reusing a base secret cannot authenticate a test player in formal.
    secret: options.environment === "production"
      ? createHmac("sha256",options.jwtSecret).update("miao-game:production:v1").digest("base64url")
      : options.jwtSecret,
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
  app.get("/health", async (_request, reply) => {
    if (options.checkPersistence) {
      try { await options.checkPersistence(); }
      catch { return reply.code(503).send({status:"unavailable"}); }
    }
    return reply.send({
      status: "ok",
      service: "miao-user-rebuild",
      capabilities: ["login", "assets", "energy-start"],
    });
  });
  const profiles=options.profiles??new MemoryProfiles();
  const leaderboard=options.leaderboard??new InMemoryLevelLeaderboardRepository({rebuild:true});
  const ranking=new RebuildLeaderboardService(options.players,profiles,leaderboard);
  const project = scheduleLeaderboardUpdates(ranking, () => app.log.warn("leaderboard projection failed"));
  registerAuthRoutes(app, {...options,onLogin:project});
  registerAssetsRoutes(app, options.players, options.now);
  registerRunRoutes(app, options.players, options.now);
  registerProgressRoutes(app, options.players, options.now, project);
  registerProfileRoutes(app,profiles,ranking,options.now);
  registerLeaderboardRoutes(app,ranking);
  const now = options.now ?? Date.now;
  const announcements = new AnnouncementService({
    repository:options.announcements ?? new InMemoryAnnouncementRepository(), now,
    ...(options.admin ? {auth:options.admin.auth, audits:options.admin.audits} : {}),
  });
  registerPublicAnnouncements(app, announcements);
  if (options.admin) {
    if (options.environment && options.admin.environment !== options.environment) throw new Error("ADMIN_ENVIRONMENT_MISMATCH");
    await registerRebuildAdmin(app,options.admin,profiles,leaderboard,options.players,now,announcements,
      options.announcementFiles ?? {config:loadCosStorageConfig({})});
  }
  await app.ready();
  return app;
}
