import Fastify from "fastify";
import { registerRebuildAdmin } from "./admin/RebuildAdminRoutes.js";
import { loadCosStorageConfig } from "./config/CosStorageConfig.js";
import { PgAdminAuth, PgAnnouncements, pgAdminRepositories } from "./db/pg/admin.js";
import { connectTestDatabase } from "./db/pg/database.js";
import { PgLeaderboard, PgProfiles } from "./db/pg/leaderboard.js";
import { PgPlayers } from "./db/pg/players.js";
import { AnnouncementService } from "./domain/announcement/AnnouncementService.js";
import { CosFileStorage } from "./infrastructure/storage/CosFileStorage.js";

// Runs on the existing test admin host. No game credentials or automatic admin creation.
export async function buildTestConsole(env: NodeJS.ProcessEnv) {
  const webOrigin = "https://admin-test.sujiegame.com";
  if (env.ADMIN_ENABLED !== "true" || env.ADMIN_WEB_ORIGIN !== webOrigin || env.APP_ENV !== "test")
    throw Error("CONSOLE_TARGET_INVALID");
  const config = loadCosStorageConfig(env);
  const pool = await connectTestDatabase(env, "console");
  const app = Fastify({ bodyLimit: 16384, trustProxy: ["127.0.0.1", "::1"] });
  app.addHook("onClose", () => pool.end());
  try {
    const schema = await pool.query(`SELECT 1 WHERE current_schema()='miao_console'
      AND NOT has_schema_privilege('miao_console','CREATE')
      AND NOT has_table_privilege('public.player_identities','SELECT')
      AND NOT has_table_privilege('public.players','DELETE')
      AND (SELECT array_agg(version ORDER BY version) FROM public.miao_migrations)=ARRAY[1]
      AND to_regclass('admin_users')='miao_console.admin_users'::regclass
      AND to_regclass('admin_sessions')='miao_console.admin_sessions'::regclass
      AND to_regclass('admin_audit')='miao_console.admin_audit'::regclass
      AND to_regclass('players')='public.players'::regclass`);
    if (!schema.rowCount) throw Error("CONSOLE_SCHEMA_INVALID");
    const users = await pool.query("SELECT 1 FROM admin_users WHERE doc->>'status'='active' AND doc->>'role'='admin' LIMIT 1");
    if (!users.rowCount) throw Error("CONSOLE_ACCOUNT_MISSING");
    const players = new PgPlayers(pool);
    const auth = new PgAdminAuth(pool);
    const { audits } = pgAdminRepositories(pool);
    const announcements = new AnnouncementService({ auth, audits, repository: new PgAnnouncements(pool) });
    app.get("/health", async (_req, reply) => {
      try {
        await pool.query("SELECT 1 FROM players LIMIT 0");
        return { status: "ok", service: "miao-test-console" };
      } catch {
        return reply.code(503).send({ status: "unavailable" });
      }
    });
    await registerRebuildAdmin(
      app, { auth, audits, reader: players, environment: "test", webOrigin, secureCookie: true },
      new PgProfiles(pool), new PgLeaderboard(pool), players, Date.now, announcements,
      { config, ...(config.enabled ? { storage: new CosFileStorage(config) } : {}) },
    );
    await app.ready();
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
