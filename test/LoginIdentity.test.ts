/* Test doubles intentionally resolve immediately; no production async work is simulated here. */
/* eslint-disable @typescript-eslint/require-await */
import { afterEach, describe, it, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { createWechatProvider } from "../src/auth/wechatProvider.js";
import { createDouyinProvider } from "../src/auth/douyinProvider.js";
import { IdentityError } from "../src/auth/IdentityProvider.js";
import { CloudBasePlayers, isDuplicateKey } from "../src/db/players.js";
import { buildLoginApp } from "../src/loginApp.js";
import { loadLoginConfig } from "../src/auth/LoginConfig.js";
import { hashPlatformIdentity } from "../src/infrastructure/persistence/IdentityHash.js";
interface LoginData {
  playerId: string;
  token: string;
  platform: string;
  expiresAt: number;
  isNew: boolean;
  code: string;
}
const secret = "test-only-0123456789-abcdefghijklmnopqrstuvwxyz";
const response = (body: unknown) => async () =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
function database() {
  const rows = new Map<string, Record<string, unknown>>();
  const history: unknown[] = [];
  const lookups: string[] = [];
  const missing = { exists: false };
  const collection = {
    async add(value: Record<string, unknown>) {
      history.push(value);
      const id = String(value._id);
      if (rows.has(id))
        throw Object.assign(Error("duplicate"), {
          code: "DATABASE_DUPLICATE_WRITE",
        });
      rows.set(id, structuredClone(value));
      return { requestId: "r" };
    },
    doc(id: string) {
      lookups.push(id);
      return {
        async get() {
          if (!rows.has(id))
            throw Object.assign(Error("missing"), {
              code: "DOCUMENT_NOT_FOUND",
            });
          return { requestId: "r", data: [structuredClone(rows.get(id))] };
        },
      };
    },
    where(filter: Record<string, unknown>) {
      return {
        async update(patch: Record<string, unknown>) {
          const row = rows.get(String(filter._id));
          if (!row || !Object.entries(filter).every(([key, value]) => value === missing ? row[key] === undefined : row[key] === value)) return { updated: 0, requestId: "r" };
          rows.set(String(filter._id), { ...row, ...patch });
          return { updated: 1, requestId: "r" };
        },
      };
    },
  };
  return {
    rows,
    history,
    lookups,
    collection,
    store: new CloudBasePlayers(collection as never, missing),
  };
}
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
async function fixture() {
  const db = database();
  let now = 1800000000000;
  const app = await buildLoginApp({
    jwtSecret: secret,
    players: db.store,
    now: () => now,
    providers: {
      wechat: {
        platform: "wechat",
        appId: "wx-one",
        resolve: async () => ({ openId: "same-open" }),
      },
      douyin: {
        platform: "douyin",
        appId: "tt-one",
        resolve: async () => ({ openId: "same-open" }),
      },
    },
  });
  apps.push(app);
  return {
    ...db,
    app,
    setNow: (value: number) => {
      now = value;
    },
  };
}
const login = (
  app: FastifyInstance,
  platform = "wechat",
  code: unknown = "fresh",
) =>
  app.inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { platform, code },
  });
describe("verified identity providers", () => {
  it("wechat accepts success without errcode and never returns session_key", async () => {
    const p = createWechatProvider({
      appId: "wx",
      secret: "hidden",
      fetcher: response({ openid: "open", session_key: "session-secret" }),
    });
    expect(await p.resolve("fresh")).toEqual({ openId: "open" });
  });
  it.each([40029, 40163])(
    "wechat classifies code error %s",
    async (errcode) => {
      await expect(
        createWechatProvider({
          appId: "wx",
          secret: "hidden",
          fetcher: response({ errcode }),
        }).resolve("bad"),
      ).rejects.toMatchObject({ code: "AUTH_CODE_INVALID" });
    },
  );
  it.each([40013, 40125, -1, 45011])(
    "wechat configuration/system error %s is INTERNAL",
    async (errcode) => {
      await expect(
        createWechatProvider({
          appId: "wx",
          secret: "hidden",
          fetcher: response({ errcode }),
        }).resolve("x"),
      ).rejects.toMatchObject({ code: "INTERNAL" });
    },
  );
  it("missing openid is AUTH_NO_IDENTITY and whitespace is not identity", async () => {
    for (const openid of [undefined, "   "])
      await expect(
        createWechatProvider({
          appId: "wx",
          secret: "hidden",
          fetcher: response({ openid }),
        }).resolve("x"),
      ).rejects.toMatchObject({ code: "AUTH_NO_IDENTITY" });
  });
  it("provider network errors do not expose secret URLs", async () => {
    await expect(
      createWechatProvider({
        appId: "wx",
        secret: "hidden",
        fetcher: async () => {
          throw Error("https://example?secret=hidden");
        },
      }).resolve("x"),
    ).rejects.toMatchObject({ code: "INTERNAL", message: "WX_NETWORK" });
  });
  it("douyin uses the minigame GET contract and top-level fields", async () => {
    let request: URL | undefined;
    let method: string | undefined;
    const p = createDouyinProvider({
      appId: "tt",
      secret: "hidden",
      fetcher: async (url, init) => {
        request = new URL(url instanceof Request ? url.url : url);
        method = init?.method;
        return new Response(
          JSON.stringify({
            error: 0,
            openid: "tt-open",
            session_key: "private",
          }),
        );
      },
    });
    expect(await p.resolve("fresh")).toEqual({ openId: "tt-open" });
    expect(request?.host).toBe("minigame.zijieapi.com");
    expect(request?.searchParams.get("code")).toBe("fresh");
    expect(method).toBe("GET");
  });
  it("douyin code/config errors are different; rejects mini-app shape", async () => {
    for (const [body, code] of [
      [{ error: 40018 }, "AUTH_CODE_INVALID"],
      [{ error: 40017 }, "INTERNAL"],
      [{ error: -1 }, "INTERNAL"],
      [{ err_no: 0, data: { openid: "wrong" } }, "INTERNAL"],
    ] as const)
      await expect(
        createDouyinProvider({
          appId: "tt",
          secret: "hidden",
          fetcher: response(body),
        }).resolve("x"),
      ).rejects.toMatchObject({ code });
  });
  it("missing platform config cannot authenticate", async () => {
    await expect(
      createDouyinProvider({
        appId: "",
        secret: "",
        fetcher: response({ error: 0, openid: "x" }),
      }).resolve("x"),
    ).rejects.toMatchObject({ code: "INTERNAL" });
  });
});
describe("identity-only HTTP login", () => {
  it("creates identity once, returns flat JWT, updates lastLogin without resetting fields", async () => {
    const f = await fixture();
    const first = await login(f.app);
    expect(first.statusCode).toBe(200);
    const data = first.json<LoginData>();
    expect(data).toMatchObject({ isNew: true, platform: "wechat" });
    expect(data.playerId).toBe("10000002");
    const identityId = "p_" + data.playerId;
    expect(data.expiresAt).toBe(1800000000000 + 7 * 86400000);
    expect(Object.keys(data).sort()).toEqual([
      "expiresAt",
      "isNew",
      "openId",
      "platform",
      "playerId",
      "progress",
      "token",
    ]);
    expect(f.app.jwt.verify(data.token)).toMatchObject({
      playerId: data.playerId,
      platform: "wechat",
    });
    const original = f.rows.get(identityId)!;
    original.custom = "retain";
    f.setNow(1800000001000);
    const again = await login(f.app);
    expect(again.json<LoginData>()).toMatchObject({
      playerId: data.playerId,
      isNew: false,
    });
    expect(f.rows.get(identityId)).toEqual({
      ...original,
      lastLoginAt: 1800000001000,
    });
    expect(f.rows.get(identityId)).toMatchObject({
      openId: "same-open",
      appId: "wx-one",
    });
    expect(first.json<{openId:string}>().openId).toBe("same-open");
    expect(first.body).not.toContain("session_key");
  });
  it("concurrent first logins use one identity and one successful create", async () => {
    const f = await fixture();
    const results = await Promise.all([login(f.app), login(f.app)]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(new Set(results.map((r) => r.json<LoginData>().playerId)).size).toBe(
      1,
    );
    expect(results.filter((r) => r.json<LoginData>().isNew)).toHaveLength(1);
    expect([...f.rows.values()].filter(row => String(row._id).startsWith("p_"))).toHaveLength(1);
  });
  it("same openid in two platforms creates separate accounts", async () => {
    const f = await fixture();
    const a = (await login(f.app)).json<LoginData>(),
      b = (await login(f.app, "douyin")).json<LoginData>();
    expect(a.playerId).not.toBe(b.playerId);
    expect([...f.rows.values()].filter(row => String(row._id).startsWith("p_"))).toHaveLength(2);
  });
  it("does not trust an injected x-wx-openid", async () => {
    const f = await fixture();
    const r = await f.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: { "x-wx-openid": "forged" },
      payload: { platform: "wechat", code: "fresh" },
    });
    expect(r.statusCode).toBe(200);
    expect(f.rows.get("p_" + r.json<LoginData>().playerId)?.openId).toBe("same-open");
  });
  it("does not expose old login or cloud-save routes", async () => {
    const f = await fixture();
    for (const path of [
      "/v1/cloud-save",
      "/v1/auth/platform-login",
    ])
      expect(
        (await f.app.inject({ method: "GET", url: path })).statusCode,
      ).toBe(404);
  });
  it("validates malformed bodies and codes", async () => {
    const f = await fixture();
    expect((await login(f.app, "other")).json<LoginData>().code).toBe(
      "PLATFORM_INVALID",
    );
    for (const code of [null, 42, "", "   "])
      expect((await login(f.app, "wechat", code)).json<LoginData>().code).toBe(
        "AUTH_CODE_INVALID",
      );
    for (const payload of ["null", "[]"])
      expect(
        (
          await f.app.inject({
            method: "POST",
            url: "/v1/auth/login",
            headers: { "content-type": "application/json" },
            payload,
          })
        ).statusCode,
      ).toBe(400);
  });
  it("JWT rejects tampering and expiration", async () => {
    const f = await fixture();
    const data = (await login(f.app)).json<LoginData>();
    expect(() => f.app.jwt.verify(data.token.slice(0, -5) + "xxxxx")).toThrow();
    const expired = f.app.jwt.sign({
      playerId: "x",
      platform: "wechat",
      exp: 1,
    });
    expect(() => f.app.jwt.verify(expired)).toThrow();
  });
  it("only code errors return 401; platform error details do not leak", async () => {
    const f = await fixture();
    for (const code of [
      "INTERNAL",
      "AUTH_CODE_INVALID",
      "AUTH_NO_IDENTITY",
    ] as const) {
      const app = await buildLoginApp({
        players: f.store,
        jwtSecret: secret,
        providers: {
          wechat: {
            platform: "wechat",
            appId: "wx",
            resolve: async () => {
              throw new IdentityError(code, "sensitive-reason");
            },
          },
        },
      });
      apps.push(app);
      const r = await login(app);
      expect(r.statusCode).toBe(code === "INTERNAL" ? 500 : 401);
      expect(r.json<LoginData>()).toEqual({ code });
      expect(r.body).not.toContain("sensitive");
    }
  });
});
describe("CloudBase identity store", () => {
  it("maps confirmed missing documents to undefined but propagates other errors", async () => {
    const f = database();
    expect(await f.store.getById("missing")).toBeUndefined();
    for (const code of [
      "DATABASE_PERMISSION_DENIED",
      "DATABASE_COLLECTION_NOT_EXIST",
      "DATABASE_TIMEOUT",
    ]) {
      const store = new CloudBasePlayers({
        doc: () => ({
          get: async () => {
            throw Object.assign(Error("failure"), { code });
          },
        }),
      } as never);
      await expect(store.getById("x")).rejects.toMatchObject({ code });
    }
  });
  it("only duplicate errors qualify as an idempotent creation race", () => {
    expect(isDuplicateKey({ code: "DATABASE_DUPLICATE_WRITE" })).toBe(true);
    expect(
      isDuplicateKey({
        code: "DATABASE_PERMISSION_DENIED",
        message: "duplicate",
      }),
    ).toBe(false);
  });
  it("fails if a last-login update does not update one identity", async () => {
    await expect(
      database().store.updateLastLogin("absent", 1),
    ).rejects.toThrow();
  });
});
describe("login configuration", () => {
  it("requires JWT and isolated CloudBase settings, not old one-platform secrets", () => {
    expect(() => loadLoginConfig({})).toThrow();
    const config = loadLoginConfig({
      JWT_SECRET: secret,
      PERSISTENCE_DRIVER: "memory",
      WX_APPID: "wx",
      WX_SECRET: "wx-secret",
    });
    expect(config.wxAppId).toBe("wx");
    expect(config.collection).toBe("rebuild_miao_players");
    expect(config.ttAppId).toBe("");
  });
});

it("recognizes the observed CloudBase HTTP E11000 primary-key shape only", () => {
  expect(
    isDuplicateKey({
      code: "DATABASE_REQUEST_FAILED",
      message:
        'bulk write error: E11000 duplicate key error collection: db.rebuild_miao_players index: _id_ dup key: { _id: "probe" }',
    }),
  ).toBe(true);
  expect(
    isDuplicateKey({
      code: "DATABASE_REQUEST_FAILED",
      message: "network failed",
    }),
  ).toBe(false);
  expect(
    isDuplicateKey({
      code: "DATABASE_REQUEST_FAILED",
      message:
        'E11000 duplicate key error collection: db.players index: another_field dup key: { another: "x" }',
    }),
  ).toBe(false);
});

it("rejects platform arrays without resolving or creating a second identity", async () => {
  const f = await fixture();
  const first = await login(f.app);
  const invalid = await f.app.inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { platform: ["wechat"], code: "fresh" },
  });
  expect(first.statusCode).toBe(200);
  expect(invalid.statusCode).toBe(400);
  expect(invalid.json<LoginData>().code).toBe("PLATFORM_INVALID");
  expect([...f.rows.values()].filter(row => String(row._id).startsWith("p_"))).toHaveLength(1);
});


describe("unique eight-digit player IDs", () => {
  it("reserves 10000001 and continues across repository instances", async () => {
    const f = database();
    expect(await f.store.allocatePlayerId()).toBe("10000002");
    expect(await f.store.allocatePlayerId()).toBe("10000003");
    expect(await new CloudBasePlayers(f.collection as never).allocatePlayerId()).toBe("10000004");
  });
  it("allocates unique numbers under concurrent calls across two repositories", async () => {
    const f = database(), second = new CloudBasePlayers(f.collection as never);
    const ids = await Promise.all(Array.from({length: 20}, (_, i) => (i % 2 ? f.store : second).allocatePlayerId()));
    expect(new Set(ids).size).toBe(20);
    expect(ids.every(id => /^[1-9]\d{7}$/.test(id) && Number(id) >= 10000002)).toBe(true);
    expect([...ids].sort()).toEqual(Array.from({length:20}, (_, i) => String(10000002+i)));
  });
  it("rejects corrupt or exhausted counters without returning a ninth digit", async () => {
    for (const value of ["10000002", NaN, 1, 99999999]) {
      const f = database(); await f.store.allocatePlayerId();
      const counter = [...f.rows.values()].find(row => !row.platform)!; counter.value = value;
      await expect(f.store.allocatePlayerId()).rejects.toThrow();
    }
  });
  it("does not mistake a counter read failure for an empty counter", async () => {
    const f=database(); f.collection.doc=()=>({get:async()=>{throw Object.assign(Error("denied"),{code:"DATABASE_PERMISSION_DENIED"});}});
    await expect(f.store.allocatePlayerId()).rejects.toMatchObject({code:"DATABASE_PERMISSION_DENIED"});
    expect(f.rows.size).toBe(0);
  });
  it("does not migrate legacy hash documents while new concurrent logins share one numeric player", async () => {
    const f=await fixture(); const id=hashPlatformIdentity({platform:"wechat",appId:"wx-one",openId:"same-open"});
    f.rows.set(id,{_id:id,platform:"wechat",appId:"wx-one",openId:"same-open",createdAt:123,lastLoginAt:123});
    const replies=await Promise.all([login(f.app),login(f.app)]);
    expect(replies.map(r=>r.statusCode)).toEqual([200,200]);
    const ids=replies.map(r=>r.json<LoginData>().playerId);
    expect(new Set(ids).size).toBe(1);expect(ids[0]).toMatch(/^[1-9]\d{7}$/);
    expect(replies.filter(r=>r.json<LoginData>().isNew)).toHaveLength(1);
    expect(f.rows.get("p_"+ids[0])?.playerId).toBe(ids[0]);
    expect(f.rows.get(id)?.createdAt).toBe(123);
    expect((await login(f.app)).json<LoginData>().playerId).toBe(ids[0]);
  });
  it("different identities and platforms receive distinct true playerIds in response and JWT", async () => {
    const f=await fixture(); const a=(await login(f.app)).json<LoginData>(); const b=(await login(f.app,"douyin")).json<LoginData>();
    expect(a.playerId).toBe("10000002");expect(b.playerId).toBe("10000003");
    expect(f.app.jwt.verify(a.token)).toMatchObject({playerId:a.playerId});expect(f.app.jwt.verify(b.token)).toMatchObject({playerId:b.playerId});
    expect(f.rows.get("p_"+a.playerId)?.playerId).toBe(a.playerId);
  });
});


it("allocates the final eight-digit ID once and never wraps", async () => {
 const f=database(); await f.store.allocatePlayerId();
 const counter=[...f.rows.values()].find(row=>!row.platform)!;counter.value=99999998;
 expect(await f.store.allocatePlayerId()).toBe("99999999");
 await expect(f.store.allocatePlayerId()).rejects.toThrow();
});
it("does not return a number unless its conditional counter update wins", async () => {
 const f=database();await f.store.allocatePlayerId();f.collection.where=()=>({update:async()=>({updated:0,requestId:"r"})});
 await expect(f.store.allocatePlayerId()).rejects.toThrow("PLAYER_ID_COUNTER_BUSY");
});
it("refuses a corrupt stored true playerId without creating another identity", async () => {
 const f=await fixture();await login(f.app);const key="i_"+hashPlatformIdentity({platform:"wechat",appId:"wx-one",openId:"same-open"});f.rows.get(key)!.playerId="100000000";
 const r=await login(f.app);expect(r.statusCode).toBe(500);expect(r.json<LoginData>()).toEqual({code:"INTERNAL"});
 expect([...f.rows.values()].filter(row=>String(row._id).startsWith("p_"))).toHaveLength(1);
});

it("repeat login reads mapping before player and preserves player data",async()=>{
 const f=await fixture();const data=(await login(f.app)).json<LoginData>();
 const mapping="i_"+hashPlatformIdentity({platform:"wechat",appId:"wx-one",openId:"same-open"});
 f.rows.get("p_"+data.playerId)!.assets={coins:0,energy:7,energyMax:10,energyRecoverAt:1800000300000};
 f.lookups.length=0;
 expect((await login(f.app)).json<LoginData>()).toMatchObject({playerId:data.playerId,isNew:false});
 expect(f.lookups).toEqual([mapping,"p_"+data.playerId,"p_"+data.playerId]);
 expect(f.rows.get("p_"+data.playerId)!.assets).toEqual({coins:0,energy:7,energyMax:10,energyRecoverAt:1800000300000});
});
it.each([{kind:"player"},{playerId:"hash"},{platform:"douyin"},{appId:"other"},{openId:"other"}])("refuses a corrupt identity mapping %j without another player",async patch=>{
 const f=await fixture();await login(f.app);
 const key="i_"+hashPlatformIdentity({platform:"wechat",appId:"wx-one",openId:"same-open"});
 Object.assign(f.rows.get(key)!,patch);const before=f.rows.size;
 expect((await login(f.app)).statusCode).toBe(500);expect(f.rows.size).toBe(before);
});
it.each([{kind:"identity"},{playerId:"10000003"},{platform:"douyin"},{appId:"other"},{openId:"other"}])("refuses a player that does not belong to its mapping %j",async patch=>{
 const f=await fixture();await login(f.app);Object.assign(f.rows.get("p_10000002")!,patch);
 expect((await login(f.app)).statusCode).toBe(500);
 expect([...f.rows.values()].filter(row=>String(row._id).startsWith("p_"))).toHaveLength(1);
});

it("rejects resolved counter bootstrap or increment failures, including invalid counts", async () => {
  const failure = {code:"DATABASE_REQUEST_FAILED",message:"write refused"};
  const bootstrap = new CloudBasePlayers({
    doc:()=>({get:async()=>({data:[]})}),add:async()=>failure,
  } as never);
  await expect(bootstrap.allocatePlayerId()).rejects.toMatchObject(failure);
  for(const result of [{updated:1,...failure},{updated:2},{updated:-1}]){
    const increment=new CloudBasePlayers({
      doc:()=>({get:async()=>({data:[{value:10000005}]})}),where:()=>({update:async()=>result}),
    } as never);
    await expect(increment.allocatePlayerId()).rejects.toThrow();
  }
});

it("recovers only a genuine resolved duplicate when another allocator bootstraps first",async()=>{
  const f=database();
  const duplicate={code:"DATABASE_REQUEST_FAILED",message:"E11000 duplicate key error index: _id_ dup key: _player_id_counter"};
  const collection={...f.collection,async add(value:Record<string,unknown>){
    await f.collection.add(value);
    return duplicate;
  }};
  expect(await new CloudBasePlayers(collection as never).allocatePlayerId()).toBe("10000003");
});


describe("pre-created verified hash identities",()=>{
 const identity={platform:"wechat",appId:"wx-one",openId:"same-open"};
 const hash=hashPlatformIdentity(identity),id="10000020";
 const mapping={_id:"i_"+hash,kind:"identity",playerId:id,platform:"wechat",appId:"wx-one",identityHash:hash,createdAt:1};
 const seeded={_id:"p_"+id,kind:"player",playerId:id,platform:"wechat",appId:"wx-one",identityHash:hash,createdAt:1,lastLoginAt:1,
  assets:{coins:595,energy:10,energyMax:10,energyRecoverAt:0,tools:{undo:0,refresh:0,hint:0,noAd:0}},rewards:{sevenSign:{progress:0,lastDate:"",firstSevenGot:false},toolOps:{opIds:[]}},wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},save:{highestClearedLevel:10,saveUpdatedAt:1}};
 it("logs directly into a fully populated formal player without importing or creating assets",async()=>{
  const f=await fixture();f.rows.set(mapping._id,structuredClone(mapping));f.rows.set(seeded._id,structuredClone(seeded));
  for(let i=0;i<2;i++){
   const r=await login(f.app);expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({playerId:id,isNew:false,openId:"same-open"});
   const a=await f.app.inject({url:"/v1/assets",headers:{"x-miao-wallet-version":"2",authorization:"Bearer "+r.json<{token:string}>().token}});
   expect(a.statusCode).toBe(200);expect(a.json()).toMatchObject({coins:595});
  }
  expect(f.history).toEqual([]);expect(f.rows.get(seeded._id)).toMatchObject({assets:seeded.assets,wallet:seeded.wallet,save:seeded.save});
  expect(new Set(f.lookups)).toEqual(new Set([mapping._id,seeded._id]));
 });
 it.each(["wrong-hash","missing-hash","wrong-openid"])("rejects %s without altering the populated account",async fault=>{
  const f=await fixture(),m={...mapping},p:Record<string,unknown>=structuredClone(seeded);
  if(fault==="wrong-hash")p.identityHash="0".repeat(64);
  if(fault==="missing-hash")delete p.identityHash;
  if(fault==="wrong-openid")p.openId="someone-else";
  f.rows.set(mapping._id,m);f.rows.set(seeded._id,p);
  expect((await login(f.app)).statusCode).toBe(500);expect(f.rows.get(seeded._id)).toEqual(p);expect(f.history).toEqual([]);
 });
});
