import {rebuildDataTarget, type RebuildEnvironment} from "../db/RebuildDataTarget.js";
export interface LoginConfig {
  jwtSecret: string;
  wxAppId: string;
  wxSecret: string;
  ttAppId: string;
  ttSecret: string;
  host: string;
  port: number;
  driver: "memory" | "cloudbase-http" | "postgres";
  environment: RebuildEnvironment;
  collection: string;
  announcementsCollection: string;
  profilesCollection: string;
  leaderboardCollection: string;
  cloudEnv: string;
  region: string;
  apiKey: string;
  instance: string;
  database: string;
}
export function loadLoginConfig(
  env: NodeJS.ProcessEnv = process.env,
): LoginConfig {
  const text = (key: string) => env[key]?.trim() ?? "";
  const driver = text("PERSISTENCE_DRIVER") || "cloudbase-http";
  const environment = text("APP_ENV") || (driver === "memory" ? "test" : "");
  if (environment !== "test" && environment !== "production") throw new Error("APP_ENV must be test or production");
  const config = {
    jwtSecret: text("JWT_SECRET"),
    wxAppId: text("WX_APPID"),
    wxSecret: text("WX_SECRET"),
    ttAppId: text("TT_APPID"),
    ttSecret: text("TT_SECRET"),
    host: text("HOST") || "0.0.0.0",
    port: Number(text("PORT") || "3000"),
    driver,
    ...rebuildDataTarget(environment),
    cloudEnv: text("CLOUDBASE_ENV_ID"),
    region: text("CLOUDBASE_REGION"),
    apiKey:
      text("CLOUDBASE_API_KEY") ||
      text("CLOUDBASE_APIKEY") ||
      text("TCB_API_KEY"),
    instance: text("CLOUDBASE_DATABASE_INSTANCE"),
    database: text("CLOUDBASE_DATABASE_NAME"),
  };
  if (Buffer.byteLength(config.jwtSecret) < 32)
    throw new Error("JWT_SECRET must contain at least 32 bytes");
  if (driver === "postgres" && environment !== "test") throw new Error("PostgreSQL requires APP_ENV=test");
  if (!["memory", "cloudbase-http", "postgres"].includes(driver))
    throw new Error("Invalid persistence driver");
  if (driver === "memory" && env.NODE_ENV === "production")
    throw new Error("Production requires CloudBase");
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error("Invalid PORT");
  if (
    driver === "cloudbase-http" &&
    [
      config.cloudEnv,
      config.region,
      config.apiKey,
      config.instance,
      config.database,
    ].some((value) => !value)
  )
    throw new Error("CloudBase login configuration is incomplete");
  return config as LoginConfig;
}
