export interface RebuildAdminConfig {
  environment: "test" | "production";
  webOrigin: string;
  account: string;
  password: string;
  displayName: string;
}
export function loadRebuildAdminConfig(env: NodeJS.ProcessEnv = process.env): RebuildAdminConfig | undefined {
  if (env.ADMIN_ENABLED !== "true") return undefined;
  const environment = env.APP_ENV;
  if (environment !== "test" && environment !== "production") throw new Error("ADMIN_APP_ENV_REQUIRED");
  const webOrigin = env.ADMIN_WEB_ORIGIN?.trim() ?? "";
  const parsed = new URL(webOrigin);
  if (parsed.protocol !== "https:" || parsed.origin !== webOrigin || parsed.username || parsed.password) throw new Error("ADMIN_HTTPS_ORIGIN_REQUIRED");
  const expectedOrigin = environment === "test" ? "https://admin-test.sujiegame.com" : "https://admin.sujiegame.com";
  if (webOrigin !== expectedOrigin) throw new Error("ADMIN_ENVIRONMENT_ORIGIN_MISMATCH");
  const account = env.ADMIN_BOOTSTRAP_ACCOUNT?.trim() ?? "", password = env.ADMIN_BOOTSTRAP_PASSWORD ?? "";
  if (account.includes("REPLACE_WITH_") || password.includes("REPLACE_WITH_")) throw new Error("ADMIN_PLACEHOLDER_CREDENTIALS");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(account) || password.length < 8) throw new Error("ADMIN_CREDENTIALS_REQUIRED");
  return {environment,webOrigin,account,password,displayName:env.ADMIN_BOOTSTRAP_DISPLAY_NAME?.trim() || "管理员"};
}
