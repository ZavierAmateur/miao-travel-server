import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Pool } from "pg";
import type { FastifyInstance } from "fastify";
import { loadLoginConfig } from "../src/auth/LoginConfig.js";

const origin = "https://admin-test.sujiegame.com";
const base = {
  APP_ENV: "test",
  NODE_ENV: "production",
  PERSISTENCE_DRIVER: "postgres",
  JWT_SECRET: "local-only-pg-test-12345678901234567890",
  PGHOST: "db",
  PGDATABASE: "miao_test_empty",
  PGUSER: "miao_test_app",
  PGPASSWORD_FILE: "/not-in-repo",
  ADMIN_ENABLED: "true",
  ADMIN_WEB_ORIGIN: origin,
  ADMIN_BOOTSTRAP_ACCOUNT: "test.admin",
  ADMIN_BOOTSTRAP_PASSWORD: "fake-local-only",
};
it("accepts PostgreSQL in the test deployment without CloudBase credentials", () => {
  expect(loadLoginConfig(base).driver).toBe("postgres");
});
it("does not let a production deployment use the test driver", () => {
  expect(() => loadLoginConfig({ ...base, APP_ENV: "production" })).toThrow(/test/i);
});

const installed = ["initdb", "pg_ctl"].every((bin) => spawnSync(bin, ["--version"]).status === 0);
describe.runIf(installed || process.env.REQUIRE_PG_TEST === "1")(
  "PostgreSQL on a private temporary Unix socket",
  () => {
    const env = { ...base };
    let dir: string, owner: Pool, app: FastifyInstance;
    let started = false;
    const cluster = () => dir + "/data";
    const providers = {
      wechat: {
        platform: "wechat" as const,
        appId: "wx-pg",
        resolve: (code: string) => Promise.resolve({ openId: code }),
      },
      douyin: {
        platform: "douyin" as const,
        appId: "tt-pg",
        resolve: (code: string) => Promise.resolve({ openId: code }),
      },
    };
    const start = async () =>
      (await import("../src/configuredApp.js")).buildConfiguredApp(env, providers, false).then((r) => r.app);
    beforeAll(async () => {
      loadLoginConfig(env);
      dir = mkdtempSync("/tmp/miao-pg-");
      env.PGHOST = dir;
      env.PGPASSWORD_FILE = dir + "/password";
      writeFileSync(env.PGPASSWORD_FILE, "isolated-test-only\n", { mode: 0o600 });
      execFileSync(
        "initdb",
        [
          "-D",
          cluster(),
          "-U",
          "postgres",
          "--no-locale",
          "-E",
          "UTF8",
          "--auth-host=reject",
          "--auth-local=scram-sha-256",
          "--pwfile=" + env.PGPASSWORD_FILE,
        ],
        { stdio: "pipe" },
      );
      execFileSync("pg_ctl", [
        "-D",
        cluster(),
        "-l",
        dir + "/postgres.log",
        "-o",
        "-h '' -k " + dir + " -p 5432",
        "-w",
        "start",
      ]);
      started = true;
      const options = {
        host: dir,
        port: 5432,
        user: "postgres",
        database: "postgres",
        password: "isolated-test-only",
        ssl: false,
      };
      const bootstrap = new Pool(options);
      try {
        await bootstrap.query(
          "CREATE ROLE miao_test_app LOGIN PASSWORD 'isolated-test-only';CREATE ROLE miao_test_migrator LOGIN PASSWORD 'isolated-test-only'",
        );
        await bootstrap.query("CREATE DATABASE miao_test_empty");
        await bootstrap.query("CREATE DATABASE miao_test_import");
      } finally {
        await bootstrap.end();
      }
      owner = new Pool({ ...options, database: base.PGDATABASE });
      await owner.query(
        "GRANT USAGE,CREATE ON SCHEMA public TO miao_test_migrator; GRANT USAGE ON SCHEMA public TO miao_test_app",
      );
      await owner.query(
        "ALTER DEFAULT PRIVILEGES FOR ROLE miao_test_migrator IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO miao_test_app; ALTER DEFAULT PRIVILEGES FOR ROLE miao_test_migrator IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO miao_test_app",
      );
      await expect(start()).rejects.toThrow(/SCHEMA/);
      const { migrate } = await import("../src/db/pg/schema.js");
      await expect(migrate(env)).rejects.toThrow(/TARGET/);
      const ddl = { ...env, PGUSER: "miao_test_migrator" };
      await expect(migrate({ ...ddl, PGDATABASE: "postgres" })).rejects.toThrow(/TARGET/);
      await migrate(ddl);
      await migrate(ddl);
      app = await start();
    }, 30000);
    afterAll(async () => {
      await app?.close();
      await owner?.end();
      if (started) execFileSync("pg_ctl", ["-D", cluster(), "-w", "stop", "-m", "fast"]);
      if (dir) rmSync(dir, { recursive: true, force: true });
    });
    async function login(code: string, platform = "wechat") {
      const r = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { platform, code } });
      expect(r.statusCode, r.body).toBe(200);
      const { token, playerId, isNew } = r.json<{ token: string; playerId: string; isNew: boolean }>();
      return { playerId, isNew, headers: { authorization: "Bearer " + token, "x-miao-wallet-version": "2" } };
    }
    it("opens the isolated import database and rejects other target names", async () => {
      const { connectTestDatabase } = await import("../src/db/pg/database.js");
      for (const name of ["miao_test_other", "miao_production", ""]) {
        await expect(connectTestDatabase({ ...env, PGDATABASE: name }, "app")).rejects.toThrow(/TARGET/);
      }
      const role = await connectTestDatabase({ ...env, PGDATABASE: "miao_test_import" }, "app");
      try {
        expect((await role.query("SELECT current_database() AS db")).rows).toEqual([{ db: "miao_test_import" }]);
      } finally {
        await role.end();
      }
    });
    it("shares game records with the isolated test console but not its admin credentials", async () => {
      const { buildTestConsole } = await import("../src/testConsole.js");
      const { readFileSync } = await import("node:fs");
      const { playerId } = await login("console-integration");
      const consoleEnv = { ...env, PGUSER: "miao_test_console" };
      await expect(buildTestConsole({ ...consoleEnv, APP_ENV: "production" })).rejects.toThrow();
      await expect(buildTestConsole({ ...consoleEnv, ADMIN_WEB_ORIGIN: "https://example.org" })).rejects.toThrow();
      await owner.query("CREATE ROLE miao_test_console LOGIN PASSWORD 'isolated-test-only'");
      await owner.query(readFileSync("scripts/test-console.sql", "utf8"));
      await expect(buildTestConsole(consoleEnv)).rejects.toThrow(/ACCOUNT/);
      await owner.query("INSERT INTO miao_console.admin_users SELECT * FROM public.admin_users");
      const consoleApp = await buildTestConsole(consoleEnv);
      try {
        expect((await consoleApp.inject({ url: "/v1/assets" })).statusCode).toBe(404);
        const url = "/admin/v1/players/" + playerId;
        expect((await consoleApp.inject({ url })).statusCode).toBe(401);
        const response = await consoleApp.inject({
          method: "POST", url: "/admin/v1/auth/login", headers: { origin },
          payload: { account: base.ADMIN_BOOTSTRAP_ACCOUNT, password: base.ADMIN_BOOTSTRAP_PASSWORD },
        });
        expect(response.statusCode).toBe(200);
        const headers = { origin, cookie: String(response.headers["set-cookie"]).split(";")[0]! };
        expect((await consoleApp.inject({ headers, url })).json()).toMatchObject({ data: { id: playerId } });
        const edit = await consoleApp.inject({
          method: "POST", url: url + "/data", headers,
          payload: { opId: "console-test-001", changes: { coins: 26 },
            expected: { adminRevision: 0, walletRevision: 0, values: { coins: 0 } } },
        });
        expect(edit.statusCode).toBe(200);
        expect((await owner.query("SELECT doc->'assets'->'coins' AS coins FROM public.players WHERE player_id=$1", [playerId])).rows).toEqual([{ coins: 26 }]);
        expect((await app.inject({ headers, url })).statusCode).toBe(401);
        const { connectTestDatabase } = await import("../src/db/pg/database.js");
        const game = await connectTestDatabase(env, "app");
        const consoleDb = await connectTestDatabase(consoleEnv, "console");
        try {
          await expect(game.query("SELECT * FROM miao_console.admin_users")).rejects.toMatchObject({ code: "42501" });
          await expect(consoleDb.query("SELECT * FROM player_identities")).rejects.toMatchObject({ code: "42501" });
          await expect(consoleDb.query("DELETE FROM players WHERE false")).rejects.toMatchObject({ code: "42501" });
        } finally {
          await game.end();
          await consoleDb.end();
        }
      } finally {
        await consoleApp.close();
      }
    });
    it("blocks incorrect passwords and keeps the application from deleting audit or identity records", async () => {
      const wrong = dir + "/wrong";
      writeFileSync(wrong, "invalid-local-password", { mode: 0o600 });
      const { connectTestDatabase } = await import("../src/db/pg/database.js");
      await expect(connectTestDatabase({ ...env, PGPASSWORD_FILE: wrong }, "app")).rejects.toMatchObject({
        code: "28P01",
      });
      const role = await connectTestDatabase(env, "app");
      try {
        for (const table of ["player_identities", "admin_audit", "miao_migrations"]) {
          await expect(role.query("DELETE FROM " + table + " WHERE false")).rejects.toMatchObject({
            code: "42501",
          });
        }
      } finally {
        await role.end();
      }
    });
    it("reserves the first id, resolves simultaneous logins once and isolates platforms", async () => {
      const users = await Promise.all(Array.from({ length: 6 }, () => login("same")));
      expect(new Set(users.map((u) => u.playerId)).size).toBe(1);
      expect(Number(users[0]!.playerId)).toBeGreaterThan(10000001);
      expect(users.filter((u) => u.isNew)).toHaveLength(1);
      expect((await login("same", "douyin")).playerId).not.toBe(users[0]!.playerId);
    });
    it("keeps only the verified identity hash in both PostgreSQL documents", async () => {
      const { playerId } = await login("pg-private-id");
      const result = await owner.query<{ hashed: boolean; exposed: boolean }>(
        `SELECT p.doc->>'identityHash' = i.doc->>'identityHash' AS hashed,
          p.doc ? 'openId' OR i.doc ? 'openId' AS exposed
         FROM players p JOIN player_identities i USING(player_id) WHERE player_id=$1`,
        [playerId],
      );
      expect(result.rows[0]).toEqual({ hashed: true, exposed: false });
      expect((await login("pg-private-id")).playerId).toBe(playerId);
    });
    it("keeps coins, energy, progress and retry receipts across pool restarts", async () => {
      const { headers, playerId } = await login("race");
      const send = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
      const startRun = () =>
        send("/v1/runs/start", { opId: "12345678-1234-4234-8234-123456789abc", levelId: "6", runSeq: 1 });
      const earn = () =>
        send("/v1/assets/coins/apply", {
          seq: 1,
          opId: "coin-1-gameplay",
          kind: "reward",
          source: "gameplay",
          delta: 20,
        });
      const sync = (highestClearedLevel: number) => send("/v1/saves/sync", { highestClearedLevel });
      for (const r of await Promise.all([startRun(), startRun(), earn(), earn(), sync(6), sync(8)]))
        expect(r.statusCode, r.body).toBe(200);
      await app.close();
      app = await start();
      expect(await login("race")).toMatchObject({ isNew: false, playerId });
      expect((await startRun()).statusCode).toBe(200);
      expect((await earn()).statusCode).toBe(200);
      expect((await sync(5)).json()).toMatchObject({ highestClearedLevel: 8 });
      expect((await app.inject({ url: "/v1/assets", headers })).json()).toMatchObject({
        coins: 20,
        energy: 9,
        clientSeq: 1,
        runSeq: 1,
      });
      const ad = () => send("/v1/assets/energy/ad", { claimId: "unique-pg-ad" });
      for (const r of await Promise.all([ad(), ad()])) expect(r.json()).toMatchObject({ adEnergyCount: 1 });
      const tool = () => send("/v1/assets/tools/apply", { opId: "pg-tool-001", delta: { hint: 2 } });
      for (const r of await Promise.all([tool(), tool()]))
        expect(r.json()).toMatchObject({ tools: { hint: 2 } });
      expect((await app.inject({ url: "/v1/assets", headers })).json()).toMatchObject({
        energy: 10,
        coins: 20,
      });
    });
    it("settles concurrent checkins once", async () => {
      const { headers } = await login("checkin");
      const sign = () =>
        app.inject({
          headers,
          method: "POST",
          url: "/v1/checkin/seven",
          payload: { businessDate: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) },
        });
      expect((await Promise.all([sign(), sign(), sign()])).map((r) => r.statusCode).sort()).toEqual([
        200, 409, 409,
      ]);
      expect((await app.inject({ url: "/v1/assets", headers })).json()).toMatchObject({ coins: 100 });
    });
    it("persists profiles, ranks within each platform and rejects stale progress after an admin reset", async () => {
      const { headers, playerId } = await login("ranked");
      const sync = (highestClearedLevel: number) =>
        app.inject({ method: "POST", url: "/v1/saves/sync", headers, payload: { highestClearedLevel } });
      await sync(19);
      const other = await login("other", "douyin");
      await app.inject({
        method: "POST",
        url: "/v1/saves/sync",
        headers: other.headers,
        payload: { highestClearedLevel: 99 },
      });
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/v1/profile",
            headers,
            payload: { nickName: "旅行猫", avatarUrl: "" },
          })
        ).statusCode,
      ).toBe(200);
      const board = async () =>
        (await app.inject({ headers, url: "/v1/leaderboard/level" })).json<{ entries: object[] }>();
      expect((await board()).entries[0]).toMatchObject({
        rank: 1,
        level: 20,
        nickName: "旅行猫",
        isSelf: true,
      });
      const admin = await signIn();
      const edit = (coins = 25) =>
        app.inject({
          method: "POST",
          headers: admin,
          url: "/admin/v1/players/" + playerId + "/data",
          payload: {
            opId: "edit-pg-0001",
            changes: { currentLevel: 1, coins },
            expected: { adminRevision: 0, walletRevision: 0, values: { currentLevel: 20, coins: 0 } },
          },
        });
      expect((await edit()).statusCode).toBe(200);
      expect((await edit()).json()).toMatchObject({ data: { alreadyApplied: true } });
      expect((await edit(26)).statusCode).toBe(409);
      expect((await sync(99)).json()).toMatchObject({ highestClearedLevel: 0, progressRevision: 1 });
      expect((await board()).entries).toContainEqual(expect.objectContaining({ level: 1, isSelf: true }));
      expect(
        (await app.inject({ url: "/admin/v1/players/" + playerId, headers: admin })).json(),
      ).toMatchObject({ data: { assets: { coins: 25 }, profile: { nickName: "旅行猫" } } });
      const page = await app.inject({ url: "/admin/v1/players?platform=wechat", headers: admin });
      expect(page.json<{ data: { items: { id: string }[] } }>().data.items.map((item) => item.id)).toContain(
        playerId,
      );
      expect(
        (await owner.query("SELECT id FROM admin_audit WHERE doc->>'action'='player.data.edit'")).rowCount,
      ).toBe(1);
    });
    async function signIn() {
      const r = await app.inject({
        method: "POST",
        url: "/admin/v1/auth/login",
        headers: { origin },
        payload: { account: base.ADMIN_BOOTSTRAP_ACCOUNT, password: base.ADMIN_BOOTSTRAP_PASSWORD },
      });
      expect(r.statusCode, r.body).toBe(200);
      return { origin, cookie: String(r.headers["set-cookie"]).split(";")[0]! };
    }
    it("persists notices and admin sessions across restart and revokes logged-out tokens", async () => {
      const headers = await signIn(),
        url = "/admin/v1/announcements";
      const payload = {
        title: "旅行",
        contentHtml: "<p>正文</p>",
        images: [],
        status: "published",
        pinned: false,
        platforms: ["wechat"],
        sortOrder: 5,
        autoPopup: true,
        startsAt: 0,
        endsAt: 0,
      };
      const result = await app.inject({ headers, method: "POST", url, payload });
      const id = result.json<{ data: { id: string } }>().data.id;
      await app.close();
      app = await start();
      expect((await app.inject({ headers, url: "/admin/v1/auth/me" })).statusCode).toBe(200);
      expect((await app.inject("/v1/announcements?platform=wechat")).json()).toMatchObject({
        data: { items: [{ title: "旅行" }] },
      });
      expect((await app.inject({ headers, method: "DELETE", url: url + "/" + id })).statusCode).toBe(200);
      expect((await app.inject({ headers, method: "POST", url: "/admin/v1/auth/logout" })).statusCode).toBe(
        200,
      );
      expect((await app.inject({ headers, url: "/admin/v1/auth/me" })).statusCode).toBe(401);
    });

    it("does not report healthy when the players table is inaccessible", async () => {
      expect((await app.inject("/health")).statusCode).toBe(200);
      await owner.query("REVOKE SELECT ON players FROM miao_test_app");
      try {
        const offline = await app.inject("/health");
        expect(offline.statusCode).toBe(503);
        expect(offline.body).not.toContain("players");
      } finally {
        await owner.query("GRANT SELECT ON players TO miao_test_app");
      }
      expect((await app.inject("/health")).statusCode).toBe(200);
    });
    it("refuses to start with missing grants or a privileged role", async () => {
      await owner.query("REVOKE UPDATE ON profiles FROM miao_test_app");
      try {
        await expect(start().then((a) => a.close())).rejects.toThrow(/PG_SCHEMA/);
      } finally {
        await owner.query("GRANT UPDATE ON profiles TO miao_test_app");
      }
      await owner.query("ALTER ROLE miao_test_app CREATEDB");
      try {
        await expect(start().then((a) => a.close())).rejects.toThrow(/PG_TARGET/);
      } finally {
        await owner.query("ALTER ROLE miao_test_app NOCREATEDB");
      }
    });
  },
);
