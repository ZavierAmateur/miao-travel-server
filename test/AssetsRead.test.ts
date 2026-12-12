/* eslint-disable @typescript-eslint/require-await */
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { CloudBasePlayers } from "../src/db/players.js";
import { buildLoginApp } from "../src/loginApp.js";

const secret = "assets-test-only-0123456789-abcdefghijklmnopqrstuvwxyz";
const initial = { coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0 };
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
async function fixture() {
  const rows = new Map<string, Record<string, unknown>>([
    ["p_10000002", { wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id: "p_10000002", kind: "player", playerId: "10000002", platform: "wechat", appId: "wx", openId: "private-wx", createdAt: 123, lastLoginAt: 456 }],
    ["p_10000003", { wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id: "p_10000003", kind: "player", playerId: "10000003", platform: "douyin", appId: "tt", openId: "private-tt", createdAt: 123, lastLoginAt: 456 }],
  ]);
  const missing = { exists: false };
  let assetWrites = 0, failQuery = false, failWrite = false;
  const at=(row:Record<string,unknown>,path:string):unknown=>path.split('.').reduce<unknown>((v,k)=>v && typeof v==='object'?(v as Record<string,unknown>)[k]:undefined,row);
  const match = (row: Record<string, unknown>, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([key, value]) => value === missing ? at(row,key)===undefined : JSON.stringify(at(row,key))===JSON.stringify(value));
  const collection = {
    async add(row: Record<string, unknown>) {
      if (rows.has(String(row._id))) throw Object.assign(Error("duplicate"), { code: "DATABASE_DUPLICATE_WRITE" });
      rows.set(String(row._id), structuredClone(row)); return { requestId: "r" };
    },
    doc(id: string) { return { async get() { if (failQuery) throw Error("database unavailable"); return { requestId: "r", data: rows.has(id) ? [structuredClone(rows.get(id))] : [] }; } }; },
    where(filter: Record<string, unknown>) {
      let limit = 100;
      return {
        limit(n: number) { limit = n; return this; },
        async get() {
          if (failQuery) throw Error("database unavailable");
          return { requestId: "r", data: [...rows.values()].filter(row => match(row, filter)).slice(0, limit).map(row => structuredClone(row)) };
        },
        async update(patch: Record<string, unknown>) {
          if (failWrite) throw Error("database unavailable");
          let updated = 0;
          for (const [id, row] of rows) if (match(row, filter)) {
            for(const [path,value] of Object.entries(patch)) {
              const keys=path.split('.');let target=row;
              for(const key of keys.slice(0,-1)){if(!target[key])target[key]={};target=target[key] as Record<string,unknown>;}
              target[keys[keys.length-1]!]=structuredClone(value);
            }
            rows.set(id,row); updated++;
            if (Object.hasOwn(patch, "assets")) assetWrites++;
          }
          return { requestId: "r", updated };
        },
      };
    },
  };
  const store = new CloudBasePlayers(collection as never, missing);
  const app = await buildLoginApp({
    jwtSecret: secret, players: store,
    providers: {
      wechat: { platform: "wechat", appId: "wx", resolve: async () => ({ openId: "private-wx" }) },
      douyin: { platform: "douyin", appId: "tt", resolve: async () => ({ openId: "private-tt" }) },
    },
  });
  apps.push(app);
  const token = (playerId = "10000002", platform = "wechat", extra = {}) => app.jwt.sign({ playerId, platform, ...extra });
  const get = (value = token(), url = "/v1/assets") => app.inject({ method: "GET", url, headers: {"x-miao-wallet-version":"2", authorization: "Bearer " + value } });
  return { app, store, rows, token, get, writes: () => assetWrites, queryFails: () => { failQuery = true; }, writeFails: () => { failWrite = true; } };
}
describe("card two asset read", () => {
  it("initializes only assets once and leaves identity metadata unchanged", async () => {
    const f = await fixture(), before = structuredClone(f.rows.get("p_10000002"));
    const response = await f.get();
    expect(response.statusCode).toBe(200); expect(response.json()).toMatchObject(initial);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(f.rows.get("p_10000002")).toMatchObject({ ...before, assets: initial }); expect(f.writes()).toBe(1);
    await f.get(); expect(f.writes()).toBe(1);
  });
  it("concurrent first reads initialize once without duplicate player records", async () => {
    const f = await fixture(); const responses = await Promise.all(Array.from({ length: 8 }, () => f.get()));
    expect(responses.map(r => r.statusCode)).toEqual(Array(8).fill(200));
    for(const r of responses)expect(r.json()).toMatchObject(initial);
    expect(f.writes()).toBe(1); expect(f.rows.size).toBe(2);
  });
  it("reads existing zero and not-yet-due partial energy without any write", async () => {
    const f = await fixture(), assets = { coins: 0, energy: 6, energyMax: 10, energyRecoverAt: Date.now() + 300000 };
    f.rows.get("p_10000002")!.assets = assets;
    const response = await f.get(); expect(response.statusCode).toBe(200); expect(response.json()).toMatchObject(assets);
    expect(f.writes()).toBe(0); expect(f.rows.get("p_10000002")!.assets).toMatchObject(assets);
  });
  it("isolates different players and rejects a platform mismatch", async () => {
    const f = await fixture();
    f.rows.get("p_10000002")!.assets = { ...initial, coins: 17 };
    f.rows.get("p_10000003")!.assets = { ...initial, coins: 29 };
    expect((await f.get()).json()).toMatchObject({ ...initial, coins: 17 });
    expect((await f.get(f.token("10000003", "douyin"))).json()).toMatchObject({ ...initial, coins: 29 });
    expect((await f.get(f.token("10000002", "douyin"))).statusCode).toBe(404);
    expect(f.writes()).toBe(0);
  });
  it("does not accept caller-selected identity in query parameters", async () => {
    const f = await fixture(), response = await f.get(f.token(), "/v1/assets?playerId=10000003");
    expect(response.statusCode).toBe(400); expect(f.writes()).toBe(0);
    expect(f.rows.get("p_10000003")!.assets).toBeUndefined();
  });
  it("rejects missing, corrupt, expired or malformed identity tokens before storage changes", async () => {
    const f = await fixture();
    expect((await f.app.inject({ method: "GET", url: "/v1/assets" })).statusCode).toBe(401);
    for (const token of ["bad", f.token("10000002", "wechat", { exp: 1 }), f.token("hash", "wechat"), f.token("10000002", "unsupported")]) {
      const r = await f.get(token); expect(r.statusCode).toBe(401); expect(r.headers["cache-control"]).toBe("no-store");
    }
    expect(f.writes()).toBe(0);
  });
  it("does not create a missing player from a signed token", async () => {
    const f = await fixture(); expect((await f.get(f.token("10000009"))).statusCode).toBe(404);
    expect(f.rows.size).toBe(2); expect(f.writes()).toBe(0);
  });
  it("does not initialize when the database query fails", async () => {
    const f = await fixture(); f.queryFails(); const r = await f.get();
    expect(r.statusCode).toBe(500); expect(r.json()).toEqual({ code: "INTERNAL" }); expect(f.writes()).toBe(0);
  });
  it("does not invent initial assets when initialization fails", async () => {
    const f = await fixture(); f.writeFails();
    expect((await f.get()).statusCode).toBe(500); expect(f.rows.get("p_10000002")!.assets).toBeUndefined();
  });
  it.each([null, {}, { ...initial, coins: -1 }, { ...initial, energy: 11 }, { ...initial, energyMax: 5 }, { ...initial, coins: 0.5 }, { ...initial, energyRecoverAt: -1 }])(
    "fails instead of resetting malformed existing assets %j", async assets => {
      const f = await fixture(); f.rows.get("p_10000002")!.assets = assets;
      expect((await f.get()).statusCode).toBe(500); expect(f.rows.get("p_10000002")!.assets).toEqual(assets); expect(f.writes()).toBe(0);
    },
  );
});
