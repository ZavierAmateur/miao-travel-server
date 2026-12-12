import { afterEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { MemoryPlayers } from "../src/db/players.js";
import { buildLoginApp } from "../src/loginApp.js";
const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(a => a.close())); });
const now = 1800000000000;
async function fixture() {
  const players = new MemoryPlayers();
  const app = await buildLoginApp({jwtSecret: "primary-key-test-only-abcdefghijklmnopqrstuvwxyz", players, now: () => now,
    providers: {wechat: {platform: "wechat", appId: "wx-primary", resolve: () => Promise.resolve({openId: "probe-owner"})}}});
  apps.push(app);
  const login = await app.inject({method: "POST", url: "/v1/auth/login", payload: {platform: "wechat", code: "probe"}});
  expect(login.statusCode).toBe(200);
  const data = login.json<{token: string; playerId: string}>();
  const id = "p_" + data.playerId;
  const headers = {"x-miao-wallet-version":"2",authorization: "Bearer " + data.token};
  return {app, players, data, id, headers};
}
it("login signs the unique playerId without internal hash or document key", async () => {
  const f = await fixture();
  expect(f.app.jwt.verify(f.data.token)).toMatchObject({playerId: "10000002", platform: "wechat"});
  expect(f.app.jwt.verify(f.data.token)).not.toHaveProperty("_id");
  expect(f.data).not.toHaveProperty("_id");
});
it("asset read and run start keep working when the playerId query is unavailable", async () => {
  const f = await fixture();
  const get = await f.app.inject({url: "/v1/assets", headers: f.headers});
  expect(get.statusCode).toBe(200);
  expect(get.json()).toMatchObject({coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0});
  const start = await f.app.inject({method: "POST", url: "/v1/runs/start", headers: f.headers, payload: {opId: randomUUID(), levelId: "6"}});
  expect(start.statusCode).toBe(200);
  expect(start.json()).toEqual({energy: 9, energyMax: 10, energyRecoverAt: now + 300000, cost: 1});
  expect((await f.players.getById(f.id))?.assets).toMatchObject({coins: 0, energy: 9, energyMax: 10, energyRecoverAt: now + 300000});
});
it("rejects malformed playerIds even when an old hash key is supplied", async () => {
  const f = await fixture();
  for (const playerId of [undefined, "", 17, "old-hash"]) {
    const token = f.app.jwt.sign({_id: f.id, playerId, platform: "wechat"});
    const headers = {"x-miao-wallet-version":"2",authorization: "Bearer " + token};
    expect((await f.app.inject({url: "/v1/assets", headers})).statusCode).toBe(401);
    expect((await f.app.inject({url: "/v1/runs/start", method: "POST", headers, payload: {opId: randomUUID(), levelId: "6"}})).statusCode).toBe(401);
  }
  expect((await f.players.getById(f.id))?.assets).toEqual({coins:0,energy:10,energyMax:10,energyRecoverAt:0});
});
it("GET reports numeric server processing time for the same measured request", async () => {
  const f = await fixture();
  const response = await f.app.inject({url: "/v1/assets", headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(response.headers["server-timing"]).toMatch(/^app;dur=\d+\.\d+$/);
});
it("GET does not write schedule normalization when no energy has been gained", async () => {
  const f = await fixture();
  await f.app.inject({url: "/v1/assets", headers: f.headers});
  const initial = {coins: 0, energy: 3, energyMax: 10, energyRecoverAt: 0};
  await f.players.updateEnergyIfUnchanged(f.id, {coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0}, initial);
  vi.spyOn(f.players, "updateEnergyIfUnchanged").mockRejectedValue(Error("read must not write without gained energy"));
  const response = await f.app.inject({url: "/v1/assets", headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({...initial, energyRecoverAt: now + 300000});
  expect((await f.players.getById(f.id))?.assets).toMatchObject(initial);
});
it("GET only writes at the due boundary and repeated reads leave the recovered row unchanged", async () => {
  const f = await fixture();
  await f.app.inject({url: "/v1/assets", headers: f.headers});
  await f.players.updateEnergyIfUnchanged(f.id, {coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0}, {coins: 17, energy: 0, energyMax: 10, energyRecoverAt: now});
  const response = await f.app.inject({url: "/v1/assets", headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({coins: 0, energy: 1, energyMax: 10, energyRecoverAt: now + 300000});
  vi.spyOn(f.players, "updateEnergyIfUnchanged").mockRejectedValue(Error("same due point must not write twice"));
  expect((await f.app.inject({url: "/v1/assets", headers: f.headers})).json()).toEqual(response.json());
});

it("server processing timing includes database time even with request logging disabled", async () => {
  const f = await fixture(), read = f.players.getById.bind(f.players);
  vi.spyOn(f.players, "getById").mockImplementation(async id => {
    await new Promise(resolve => setTimeout(resolve, 25)); return read(id);
  });
  const response = await f.app.inject({url: "/v1/assets", headers: f.headers});
  expect(response.statusCode).toBe(200);
  const duration = Number(String(response.headers["server-timing"]).split("=")[1]);
  expect(duration).toBeGreaterThanOrEqual(20);
});
