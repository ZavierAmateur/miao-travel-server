import { CloudBaseAnnouncementRepository } from "./infrastructure/repositories/CloudBaseAnnouncementRepository.js";
import { CosFileStorage } from "./infrastructure/storage/CosFileStorage.js";
import { loadCosStorageConfig } from "./config/CosStorageConfig.js";
import { loadRebuildAdminConfig } from "./admin/RebuildAdminConfig.js";
import { CloudBaseRebuildAdminPlayers } from "./admin/RebuildAdminPlayers.js";
import type { RebuildAdminOptions } from "./admin/RebuildAdminRoutes.js";
import { AdminAuthService } from "./domain/admin/AdminAuthService.js";
import {
  CloudBaseAdminUserRepository,
  CloudBaseAdminSessionRepository,
  CloudBaseAdminAuditRepository,
} from "./infrastructure/repositories/CloudBaseAdminRepositories.js";
import { CloudBaseProfiles, MemoryProfiles } from "./db/profiles.js";
import { CloudBaseLevelLeaderboardRepository } from "./infrastructure/repositories/CloudBaseLevelLeaderboardRepository.js";
import { InMemoryLevelLeaderboardRepository } from "./infrastructure/repositories/InMemoryLevelLeaderboardRepository.js";
import cloudbase from "@cloudbase/js-sdk";
import { loadLoginConfig } from "./auth/LoginConfig.js";
import { createWechatProvider } from "./auth/wechatProvider.js";
import { createDouyinProvider } from "./auth/douyinProvider.js";
import { CloudBasePlayers, MemoryPlayers } from "./db/players.js";
import { buildLoginApp } from "./loginApp.js";
import type { CloudBaseDatabase } from "./infrastructure/persistence/CloudBaseDatabase.js";

import type { IdentityProviders } from "./auth/IdentityProvider.js";
import { connectTestDatabase } from "./db/pg/database.js";
import { requireSchema } from "./db/pg/schema.js";
import { PgPlayers } from "./db/pg/players.js";
import { PgProfiles, PgLeaderboard } from "./db/pg/leaderboard.js";
import { PgAdminAuth, pgAdminRepositories, PgAnnouncements } from "./db/pg/admin.js";

export async function buildConfiguredApp(
  env: NodeJS.ProcessEnv,
  providers?: IdentityProviders,
  logger = true,
) {
  const config = loadLoginConfig(env);
  const adminConfig = loadRebuildAdminConfig(env);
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

  const pg = config.driver === "postgres" ? await connectTestDatabase(env, "app") : undefined;
  try {
    if (pg) await requireSchema(pg);
    const pgPlayers = pg ? new PgPlayers(pg) : undefined;
    let admin: RebuildAdminOptions | undefined;
    if (adminConfig) {
      const { environment, webOrigin, account, password, displayName } = adminConfig;
      if (pg && pgPlayers) {
        admin = {
          auth: new PgAdminAuth(pg),
          audits: pgAdminRepositories(pg).audits,
          reader: pgPlayers,
          environment,
          webOrigin,
          secureCookie: true,
        };
      } else if (database) {
        const prefix = "rebuild_miao_admin_" + environment;
        const audits = new CloudBaseAdminAuditRepository(database.collection(prefix + "_audit_logs"));
        const auth = new AdminAuthService({
          users: new CloudBaseAdminUserRepository(database.collection(prefix + "_users")),
          sessions: new CloudBaseAdminSessionRepository(database.collection(prefix + "_sessions")),
          audits,
        });
        admin = {
          auth,
          audits,
          reader: new CloudBaseRebuildAdminPlayers(database.collection(config.collection), database.command),
          environment,
          webOrigin,
          secureCookie: true,
        };
      } else throw Error("ADMIN_REQUIRES_PERSISTENCE");
      await admin.auth.ensureBootstrapAdmin(account, password, displayName);
    }
    // 公告图片存储未就绪时，仅上传不可用，游戏和文字公告仍可使用。
    let cos = loadCosStorageConfig({});
    if (admin) {
      try {
        cos = loadCosStorageConfig(env);
      } catch {
        console.warn("公告图片上传已禁用，请检查 COS 配置");
      }
    }

    const stores =
      pg && pgPlayers
        ? {
            players: pgPlayers,
            profiles: new PgProfiles(pg),
            leaderboard: new PgLeaderboard(pg),
            announcements: new PgAnnouncements(pg),
            checkPersistence: async () => {
              await pg.query("SELECT 1 FROM players LIMIT 0");
            },
            closePersistence: () => pg.end(),
          }
        : database
          ? {
              players: new CloudBasePlayers(
                database.collection(config.collection),
                database.command.exists?.(false),
                database.command,
              ),
              profiles: new CloudBaseProfiles(database.collection(config.profilesCollection)),
              leaderboard: new CloudBaseLevelLeaderboardRepository(
                database.collection(config.leaderboardCollection),
                database,
                { rebuild: true },
              ),
              announcements: new CloudBaseAnnouncementRepository(
                database.collection(config.announcementsCollection),
              ),
            }
          : {
              players: new MemoryPlayers(),
              profiles: new MemoryProfiles(),
              leaderboard: new InMemoryLevelLeaderboardRepository({ rebuild: true }),
            };
    const app = await buildLoginApp({
      ...stores,
      announcementFiles: { config: cos, ...(cos.enabled ? { storage: new CosFileStorage(cos) } : {}) },
      ...(admin ? { admin } : {}),
      jwtSecret: config.jwtSecret,
      environment: config.environment,
      logger,
      providers: providers ?? {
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

    return { app, port: config.port, host: config.host };
  } catch (error) {
    await pg?.end();
    throw error;
  }
}
