import cloudbase from "@cloudbase/js-sdk";
import assert from "node:assert/strict";
import { request as httpsRequest } from "node:https";
import { resolve4 } from "node:dns/promises";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { CloudBasePlayers } from "../src/db/players.js";
import { hashPlatformIdentity } from "../src/infrastructure/persistence/IdentityHash.js";
import { isMissingDocument } from "../src/infrastructure/persistence/CloudBaseErrors.js";
import { buildLoginApp } from "../src/loginApp.js";
import type { CloudBaseDatabase } from "../src/infrastructure/persistence/CloudBaseDatabase.js";

if (!process.argv.includes("--apply")) {
  console.log(JSON.stringify({dryRun: true, collection: "rebuild_miao_players", writes: "two temporary owned probe identities; never real players or the ID counter"}));
} else {
  const remote = process.argv.includes("--remote");
  const remoteHost = "api-test.sujiegame.com";
  const remoteIp = remote ? (await resolve4(remoteHost))[0] : undefined;
  const env = process.env, apiKey = env.CLOUDBASE_API_KEY || env.CLOUDBASE_APIKEY || env.TCB_API_KEY;
  if (!env.CLOUDBASE_ENV_ID || !env.CLOUDBASE_REGION || !apiKey || !env.CLOUDBASE_DATABASE_INSTANCE || !env.CLOUDBASE_DATABASE_NAME) throw Error("Missing CloudBase probe settings");
  const database = cloudbase.init({env: env.CLOUDBASE_ENV_ID, region: env.CLOUDBASE_REGION, accessKey: apiKey, timeout: 5000})
    .database({instance: env.CLOUDBASE_DATABASE_INSTANCE, database: env.CLOUDBASE_DATABASE_NAME}) as CloudBaseDatabase;
  if (!database.command.exists) throw Error("CloudBase exists query unavailable");
  const collection = database.collection("rebuild_miao_players");
  const store = new CloudBasePlayers(collection, database.command.exists(false));
  const probe = "assets-probe-" + randomUUID();
  const identities = (["wechat", "douyin"] as const).map(platform => ({platform, appId: "probe-only", openId: probe + "-" + platform}));
  const ids = identities.map(hashPlatformIdentity);
  const playerIds: string[] = [];
  const report: Record<string, unknown> = {probeId: probe, collection: "rebuild_miao_players", realCounterTouched: false, realPlayersTouched: false, endpoint: remote ? "https://" + remoteHost : "in-process"};
  let app: Awaited<ReturnType<typeof buildLoginApp>> | undefined;
  try {
    for (let index = 0; index < 2; index++) {
      const playerId = String(randomInt(90000000, 99999999));
      assert.equal((await collection.where({playerId}).count()).total, 0, "probe number already used");
      assert.ok(!playerIds.includes(playerId)); playerIds.push(playerId);
      const identity = identities[index]!;
      await store.create({_id: ids[index]!, playerId, ...identity, createdAt: 123, lastLoginAt: 456});
    }
    app = await buildLoginApp({jwtSecret: remote ? env.JWT_SECRET ?? "" : randomBytes(48).toString("base64url"), players: store, providers: {}});
    const activeApp = app;
    const token = (index: number, platform = identities[index]!.platform) => activeApp.jwt.sign({playerId: playerIds[index], platform}, {expiresIn: "5m"});
    const get = async (value: string, url = "/v1/assets") => {
      if (!remote) return activeApp.inject({method: "GET", url, headers: {authorization: "Bearer " + value}});
      return new Promise<{statusCode: number; json(): unknown}>((resolve, reject) => {
        const request = httpsRequest({hostname: remoteIp!, servername: remoteHost, port: 443, path: url,
          headers: {host: remoteHost, authorization: "Bearer " + value}, timeout: 15000}, response => {
          let body = "";
          response.setEncoding("utf8"); response.on("data", chunk => { body += chunk; });
          response.on("end", () => {
            try { const data: unknown = JSON.parse(body); resolve({statusCode: response.statusCode ?? 0, json: () => data}); }
            catch { reject(Error("Invalid remote JSON")); }
          });
          response.on("error", reject);
        });
        request.on("error", reject); request.on("timeout", () => request.destroy(Error("Remote probe timed out"))); request.end();
      });
    };
    const replies = await Promise.all(Array.from({length: 8}, () => get(token(0))));
    assert.ok(replies.every(reply => reply.statusCode === 200));
    for (const reply of replies) assert.deepEqual(reply.json(), {coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0});
    assert.equal((await collection.where({_id: ids[0]}).count()).total, 1);
    assert.equal((await store.getById(ids[0]!))?.createdAt, 123);
    assert.equal(await store.initializeAssetsIfMissing(ids[0]!), false);
    report.concurrentInitialization = {passed: true, replies: 8, playerDocuments: 1, initializedOnlyOnce: true};
    const existing = {coins: 73, energy: 6, energyMax: 10, energyRecoverAt: 1000};
    await collection.where({_id: ids[0]}).update({assets: existing});
    const other = {coins: 29, energy: 10, energyMax: 10, energyRecoverAt: 0};
    await collection.where({_id: ids[1]}).update({assets: other});
    assert.equal(await store.initializeAssetsIfMissing(ids[0]!), false);
    assert.deepEqual((await get(token(0))).json(), existing);
    assert.deepEqual((await get(token(1))).json(), other);
    assert.deepEqual((await store.getById(ids[0]!))?.assets, existing);
    report.existingAssetsNotResetOrRecovered = true;
    assert.equal((await get(token(0, "douyin"))).statusCode, 404);
    assert.equal((await get(token(0), "/v1/assets?playerId=" + playerIds[1])).statusCode, 400);
    assert.equal((await get("bad")).statusCode, 401);
    report.accountAndPlatformIsolation = true;
    report.authenticationAndQueryIdentityRejected = true;
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.failure = {name: error instanceof Error ? error.name : "unknown", code: (error as {code?: unknown})?.code};
    process.exitCode = 1;
  } finally {
    await app?.close();
    const cleaned: boolean[] = [];
    for (let index = 0; index < ids.length; index++) {
      try {
        const row = await store.getById(ids[index]!);
        if (!row) { cleaned.push(true); continue; }
        if (row.openId !== identities[index]!.openId || row.appId !== "probe-only") { cleaned.push(false); continue; }
        await collection.doc(ids[index]!).remove(); cleaned.push(true);
      } catch (error) { cleaned.push(isMissingDocument(error)); }
    }
    report.cleanup = cleaned;
    if (!cleaned.every(Boolean)) process.exitCode = 1;
    console.log(JSON.stringify(report, null, 2));
    process.exit(process.exitCode || 0);
  }
}
