import { CloudBaseAnnouncementRepository } from "./infrastructure/repositories/CloudBaseAnnouncementRepository.js";
import { CosFileStorage } from "./infrastructure/storage/CosFileStorage.js";
import { loadCosStorageConfig } from "./config/CosStorageConfig.js";
import { loadRebuildAdminConfig } from "./admin/RebuildAdminConfig.js";
import { CloudBaseRebuildAdminPlayers } from "./admin/RebuildAdminPlayers.js";
import type { RebuildAdminOptions } from "./admin/RebuildAdminRoutes.js";
import { AdminAuthService } from "./domain/admin/AdminAuthService.js";
import { CloudBaseAdminUserRepository, CloudBaseAdminSessionRepository, CloudBaseAdminAuditRepository } from "./infrastructure/repositories/CloudBaseAdminRepositories.js";
import {CloudBaseProfiles,MemoryProfiles} from "./db/profiles.js";
import {CloudBaseLevelLeaderboardRepository} from "./infrastructure/repositories/CloudBaseLevelLeaderboardRepository.js";
import {InMemoryLevelLeaderboardRepository} from "./infrastructure/repositories/InMemoryLevelLeaderboardRepository.js";
import cloudbase from "@cloudbase/js-sdk";
import { loadLoginConfig } from "./auth/LoginConfig.js";
import { createWechatProvider } from "./auth/wechatProvider.js";
import { createDouyinProvider } from "./auth/douyinProvider.js";
import { CloudBasePlayers, MemoryPlayers } from "./db/players.js";
import { buildLoginApp } from "./loginApp.js";
import type { CloudBaseDatabase } from "./infrastructure/persistence/CloudBaseDatabase.js";

const config = loadLoginConfig();
const database =
  config.driver === "cloudbase-http"
    ? (cloudbase
        .init({
          env: config.cloudEnv,
          region: config.region,
          accessKey: config.apiKey,
          timeout: 5000,
        })
        .database({
          instance: config.instance,
          database: config.database,
        }) as CloudBaseDatabase)
    : undefined;
const adminConfig = loadRebuildAdminConfig();
let admin: RebuildAdminOptions | undefined;
if (adminConfig) {
  if (!database) throw new Error("ADMIN_REQUIRES_CLOUDBASE");
  const prefix = "rebuild_miao_admin_" + adminConfig.environment;
  const audits = new CloudBaseAdminAuditRepository(database.collection(prefix + "_audit_logs"));
  const auth = new AdminAuthService({
    users:new CloudBaseAdminUserRepository(database.collection(prefix + "_users")),
    sessions:new CloudBaseAdminSessionRepository(database.collection(prefix + "_sessions")),
    audits,
  });
  await auth.ensureBootstrapAdmin(adminConfig.account,adminConfig.password,adminConfig.displayName);
  admin = {auth,audits,reader:new CloudBaseRebuildAdminPlayers(database.collection(config.collection),database.command),
    environment:adminConfig.environment,webOrigin:adminConfig.webOrigin,secureCookie:true};
}
// 公告图片存储未就绪时，仅上传不可用，游戏和文字公告仍可使用。
let cos = loadCosStorageConfig({});
if (admin) {
  try { cos = loadCosStorageConfig(); }
  catch { console.warn("公告图片上传已禁用，请检查 COS 配置"); }
}
const app = await buildLoginApp({
  ...(database ? {announcements:new CloudBaseAnnouncementRepository(database.collection(config.announcementsCollection))} : {}),
  announcementFiles:{config:cos,...(cos.enabled ? {storage:new CosFileStorage(cos)} : {})},
  ...(admin ? {admin} : {}),
  jwtSecret: config.jwtSecret,
  environment: config.environment,
  logger: true,
  players: database
    ? new CloudBasePlayers(database.collection(config.collection), database.command.exists?.(false), database.command)
    : new MemoryPlayers(),
  profiles: database ? new CloudBaseProfiles(database.collection(config.profilesCollection)) : new MemoryProfiles(),
  leaderboard: database ? new CloudBaseLevelLeaderboardRepository(database.collection(config.leaderboardCollection),database,{rebuild:true}) : new InMemoryLevelLeaderboardRepository({rebuild:true}),
  providers: {
    wechat: createWechatProvider({
      appId: config.wxAppId,
      secret: config.wxSecret,
    }),
    douyin: createDouyinProvider({
      appId: config.ttAppId,
      secret: config.ttSecret,
    }),
  },
});
const shutdown = async () => {
  await app.close();
  // CloudBase SDK timers can keep the process alive after Fastify drains requests.
  process.exit(0);
};
process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.fatal(
    { errorName: error instanceof Error ? error.name : "unknown" },
    "login server failed",
  );
  process.exitCode = 1;
}
