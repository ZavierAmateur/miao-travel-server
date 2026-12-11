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
const app = await buildLoginApp({
  jwtSecret: config.jwtSecret,
  logger: true,
  players: database
    ? new CloudBasePlayers(database.collection(config.collection), database.command.exists?.(false), database.command)
    : new MemoryPlayers(),
  profiles: database ? new CloudBaseProfiles(database.collection("rebuild_miao_player_profiles")) : new MemoryProfiles(),
  leaderboard: database ? new CloudBaseLevelLeaderboardRepository(database.collection("rebuild_miao_level_leaderboard"),database,{rebuild:true}) : new InMemoryLevelLeaderboardRepository({rebuild:true}),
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
