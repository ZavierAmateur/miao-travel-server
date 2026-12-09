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
  const store = new CloudBasePlayers(collection, database.command.exists(false), database.command);
  const probe = "energy-probe-" + randomUUID();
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
    const call = async (url: string, body?: object, value = token(0)) => {
      if (!remote) { const response = await activeApp.inject({method: body ? "POST" : "GET", url, headers: {authorization: "Bearer " + value}, ...(body ? {payload: body} : {})}); return {statusCode: response.statusCode, json: (): unknown => response.json(), serverDateMs: Date.parse(String(response.headers.date))}; }
      return new Promise<{statusCode: number; json(): unknown; serverDateMs: number}>((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : undefined;
        const request = httpsRequest({hostname: remoteIp!, servername: remoteHost, port: 443, path: url, method: body ? "POST" : "GET",
          headers: {host: remoteHost, authorization: "Bearer " + value, "content-type": "application/json", ...(payload ? {"content-length": Buffer.byteLength(payload)} : {})}, timeout: 15000}, response => {
          let text = ""; response.setEncoding("utf8"); response.on("data", chunk => {text += chunk;});
          response.on("end", () => {try {const data: unknown = JSON.parse(text); resolve({statusCode: response.statusCode ?? 0, json: () => data, serverDateMs: Date.parse(String(response.headers.date))});}catch {reject(Error("Invalid remote JSON"));}});response.on("error", reject);
        }); request.on("error", reject); request.on("timeout", () => request.destroy(Error("Remote timeout")));request.end(payload);
      });
    };
    const step = 300000, full = {coins: 17, energy: 10, energyMax: 10, energyRecoverAt: 0};
    const seed = async (assets: typeof full, index = 0) => {await collection.where({_id: ids[index]}).update({assets, recentOps: []});};
    const read = () => call("/v1/assets");
    const start = (opId = randomUUID(), value = token(0)) => call("/v1/runs/start", {opId, levelId: "6"}, value);
    // First debit also covers a legacy player with no recentOps field yet.
    await collection.where({_id: ids[0]}).update({assets: full});
    const timestamp = Date.now(), opId = randomUUID(), next = {...full, energy: 9, energyRecoverAt: timestamp + step};
    const winners = await Promise.all(Array.from({length: 8}, () => store.updateEnergyIfUnchanged(ids[0]!, full, next, opId)));
    assert.equal(winners.filter(Boolean).length, 1);
    assert.deepEqual((await store.getById(ids[0]!))?.recentOps, [opId]);
    assert.equal((await start(opId)).statusCode, 200);
    assert.equal(((await store.getById(ids[0]!))?.assets as typeof full).energy, 9);
    report.realConditionalUpdateExactlyOneWinner = true;
    for (const [energy, ago, expected] of [[5,120000,6],[5,1500000,10],[0,1500000,6]] as const) {
      await seed({...full, energy, energyRecoverAt: Date.now() - ago});
      const r = await read(); assert.equal(r.statusCode, 200); assert.equal((r.json() as typeof full).energy, expected);
      assert.equal((r.json() as typeof full).coins, 17);
    }
    report.recoveryCases5And6 = true;
    await seed({...full, energy: 9, energyRecoverAt: Date.now() - 1000});
    const beforeFullStart = Date.now(), recoveredFull = await start(), afterFullStart = Date.now();
    assert.equal(recoveredFull.statusCode, 200); const after = recoveredFull.json() as typeof full;
    report.fullAfterRecoveryObserved = {beforeFullStart, afterFullStart, response: after};
    assert.equal(after.energy, 9); assert.ok(Math.abs(after.energyRecoverAt - step - recoveredFull.serverDateMs) < 2000, "recovery point must be five minutes after server HTTP Date (second precision)");
    await seed(full); const started = await start(); const startedData = started.json() as typeof full;
    assert.equal(started.statusCode, 200);assert.equal(startedData.energy, 9);assert.ok(Math.abs(startedData.energyRecoverAt - step - started.serverDateMs) < 2000);
    const preserved = Date.now() + 120000;await seed({...full, energy: 8, energyRecoverAt: preserved});
    assert.deepEqual((await start()).json(), {energy: 7, energyMax: 10, energyRecoverAt: preserved, cost: 1});
    report.fullAndPartiallyRecoveredCountdowns = true;
    await seed({...full, energy: 0, energyRecoverAt: preserved});const rejected = await start();assert.equal(rejected.statusCode, 402);
    assert.equal(((await store.getById(ids[0]!))?.assets as typeof full).energy, 0);assert.deepEqual((await store.getById(ids[0]!))?.recentOps, []);
    report.insufficientNeverNegative = true;
    const due = Date.now() - 120000;await seed({...full, energy: 5, energyRecoverAt: due});
    const together = await Promise.all([start(), ...Array.from({length: 8}, read)]);assert.ok(together.every(r => r.statusCode === 200));
    assert.deepEqual((await store.getById(ids[0]!))?.assets, {...full, energy: 5, energyRecoverAt: due + step});
    report.concurrentGetAndDebit = true;
    await seed(full);const repeatedId = randomUUID();const repeated = await Promise.all(Array.from({length: 8}, () => start(repeatedId)));
    assert.ok(repeated.every(r => r.statusCode === 200));assert.deepEqual((await store.getById(ids[0]!))?.recentOps, [repeatedId]);
    assert.equal(((await store.getById(ids[0]!))?.assets as typeof full).energy, 9);report.repeatedSameOpExactlyOnce = true;
    await seed(full); const operations = Array.from({length: 9}, () => randomUUID());
    for (const op of operations) assert.equal((await start(op)).statusCode, 200);
    assert.deepEqual((await store.getById(ids[0]!))?.recentOps, operations.slice(-8));report.boundedEightOps = true;
    await seed({...full, coins: 29}, 1);assert.equal((await start(operations[0], token(1))).statusCode, 200);
    assert.equal(((await store.getById(ids[1]!))?.assets as typeof full).energy, 9);assert.equal(((await store.getById(ids[0]!))?.assets as typeof full).energy, 1);
    report.platformIsolationAndCoinsUntouched = true;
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
