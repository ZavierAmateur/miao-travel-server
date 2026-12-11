import cloudbase from "@cloudbase/js-sdk";
import {randomBytes, randomInt, randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {CloudBasePlayers, isDuplicateKey, PLAYER_ID_COUNTER, isNumericPlayerId} from "../src/db/players.js";
import {isMissingDocument} from "../src/infrastructure/persistence/CloudBaseErrors.js";
import {hashPlatformIdentity} from "../src/infrastructure/persistence/IdentityHash.js";
import {buildLoginApp} from "../src/loginApp.js";
import type {CloudBaseCollectionReference, CloudBaseDatabase} from "../src/infrastructure/persistence/CloudBaseDatabase.js";

const collectionName = "rebuild_miao_players";
if (!process.argv.includes("--apply")) {
  console.log(JSON.stringify({dryRun: true, collection: collectionName, writes: "temporary owned identity/player docs and isolated counter; cleaned in finally"}));
} else {
  const env = process.env, apiKey = env.CLOUDBASE_API_KEY || env.CLOUDBASE_APIKEY || env.TCB_API_KEY;
  assert.equal(env.CLOUDBASE_ENV_ID, "cloud1-d3guut2kr1085b24f");
  assert.ok(env.CLOUDBASE_REGION && apiKey && env.CLOUDBASE_DATABASE_INSTANCE && env.CLOUDBASE_DATABASE_NAME);
  const db = cloudbase.init({env: env.CLOUDBASE_ENV_ID, region: env.CLOUDBASE_REGION, accessKey: apiKey, timeout: 5000})
    .database({instance: env.CLOUDBASE_DATABASE_INSTANCE, database: env.CLOUDBASE_DATABASE_NAME}) as CloudBaseDatabase;
  if (!db.command.exists) throw Error("CloudBase exists unavailable");
  const collection = db.collection(collectionName), probe = "login-key-probe-" + randomUUID();
  const counterKey = probe + "-counter", owned = new Set<string>();
  const counterId = (id: string) => id === PLAYER_ID_COUNTER ? counterKey : id;
  const mapCounter = (row: object) => {
    const value = row as {_id?: string};
    return value._id ? {...row, _id: counterId(value._id)} : row;
  };
  const probeCollection: CloudBaseCollectionReference = {
    async add(row: object) {
      const mapped = mapCounter(row) as {_id: string};
      const result = await collection.add(mapped); owned.add(mapped._id); return result;
    },
    doc: id => collection.doc(counterId(id)),
    where: query => collection.where(mapCounter(query)),
    aggregate: () => collection.aggregate(),
  };
  const store = new CloudBasePlayers(probeCollection, db.command.exists(false), db.command);
  const secondStore = new CloudBasePlayers(probeCollection, db.command.exists(false), db.command);
  const identities = {wechat: {platform: "wechat" as const, appId: "probe-only", openId: probe},
    douyin: {platform: "douyin" as const, appId: "probe-only", openId: probe}};
  const report: {passed: boolean; checks: Record<string, unknown>; cleanup: boolean; failure?: {name: string; code?: unknown; message: string}} = {passed: false, checks: {}, cleanup: false};
  const apps: Awaited<ReturnType<typeof buildLoginApp>>[] = [];
  try {
    // Isolated random high-range sequence; never reads or changes the real counter.
    const seed = randomInt(91000000, 98000000);
    await probeCollection.add({_id: PLAYER_ID_COUNTER, kind: "player-id-counter", value: seed});
    const missingKey = "i_" + hashPlatformIdentity({...identities.wechat, openId: probe + "-missing"});
    assert.equal(await store.getIdentityById(missingKey), undefined);
    report.checks.missingDocument = true;
    const duplicate = {_id: "i_" + hashPlatformIdentity({...identities.wechat, openId: probe + "-duplicate"}), kind: "identity" as const, playerId: String(seed + 100), ...identities.wechat, createdAt: Date.now()};
    await store.createIdentity(duplicate);
    try { await store.createIdentity(duplicate); assert.fail("duplicate was accepted"); }
    catch (error) { assert.ok(isDuplicateKey(error)); report.checks.duplicatePrimaryKey = true; }
    const jwtSecret = randomBytes(48).toString("base64url");
    for (const players of [store, secondStore]) apps.push(await buildLoginApp({jwtSecret, players,
      providers: {
        wechat: {...identities.wechat, resolve: () => Promise.resolve({openId: probe})},
        douyin: {...identities.douyin, resolve: () => Promise.resolve({openId: probe})},
      }}));
    const login = (index: number, platform = "wechat") => apps[index]!.inject({method: "POST", url: "/v1/auth/login", payload: {platform, code: "probe-fresh"}});
    const replies = await Promise.all(Array.from({length: 6}, (_, index) => login(index % 2)));
    assert.deepEqual(replies.map(r => r.statusCode), Array(6).fill(200));
    const results = replies.map(r => r.json<{playerId: string; token: string; isNew: boolean}>());
    const playerId = results[0]!.playerId;
    assert.ok(isNumericPlayerId(playerId)); assert.notEqual(playerId, "10000001");
    assert.equal(new Set(results.map(r => r.playerId)).size, 1);
    assert.equal(results.filter(r => r.isNew).length, 1);
    const key = "p_" + playerId, mappingKey = "i_" + hashPlatformIdentity(identities.wechat);
    const row = await store.getById(key), mapping = await store.getIdentityById(mappingKey);
    assert.equal(row?._id, key); assert.equal(row?.kind, "player"); assert.equal(row?.playerId, playerId); assert.equal(row?.openId, probe);
    const playerMatches = await collection.where({kind: "player", playerId}).get();
    assert.deepEqual(playerMatches.data.map(row => (row as {_id?: unknown})._id), [key]);
    report.checks.playerKindFieldQueryExcludesMapping = true;
    assert.equal(mapping?.kind, "identity"); assert.equal(mapping?.playerId, playerId);
    assert.ok(row && !Object.hasOwn(row, "assets")); assert.ok(mapping && !Object.hasOwn(mapping, "assets"));
    assert.equal((await collection.where({_id: key}).count()).total, 1);
    assert.equal((await collection.where({_id: mappingKey}).count()).total, 1);
    assert.equal([...owned].filter(id => id.startsWith("p_")).length, 1);
    report.checks.concurrentLogin = {passed: true, processes: 1, appInstances: 2, replies: 6, players: 1, mappings: 1, oneIsNew: true};
    for (let n = 0; n < 5; n++) assert.deepEqual((await login(n % 2)).json<{playerId: string; isNew: boolean}>().playerId, playerId);
    report.checks.fiveLoginsSamePlayerId = true;
    const claims = apps[0]!.jwt.verify(results[0]!.token);
    assert.deepEqual(Object.keys(claims).sort(), ["exp", "iat", "platform", "playerId"]);
    report.checks.jwtHasPlayerIdWithoutHash = true;
    const other = (await login(1, "douyin")).json<{playerId: string; token: string}>();
    assert.ok(isNumericPlayerId(other.playerId)); assert.notEqual(other.playerId, playerId);
    const allocations = await Promise.all(Array.from({length: 8}, (_, n) => (n % 2 ? store : secondStore).allocatePlayerId()));
    assert.equal(new Set(allocations).size, 8); assert.ok(allocations.every(id => isNumericPlayerId(id) && id !== playerId && id !== other.playerId));
    report.checks.distinctPlatformAndConcurrentPlayerIds = true;
    const headers = {authorization: "Bearer " + results[0]!.token};
    assert.equal((await apps[0]!.inject({url: "/v1/assets", headers})).statusCode, 200);
    const bad = results[0]!.token.slice(0, -8) + "xxxxxxxx";
    assert.equal((await apps[0]!.inject({url: "/v1/assets", headers: {authorization: "Bearer " + bad}})).statusCode, 401);
    const expired = apps[0]!.jwt.sign({playerId, platform: "wechat", exp: 1});
    assert.equal((await apps[0]!.inject({url: "/v1/assets", headers: {authorization: "Bearer " + expired}})).statusCode, 401);
    assert.equal((await login(0)).json<{playerId: string}>().playerId, playerId);
    report.checks.invalidExpiredJwtAndRelogin = true;
    await collection.where({_id: mappingKey}).update({playerId: "bad"});
    assert.equal((await login(0)).statusCode, 500);
    assert.equal((await collection.where({_id: key}).count()).total, 1);
    report.checks.corruptMappingRejected = true;
    report.checks.realCounterTouched = false;
    report.checks.realPlayersTouched = false;
    report.passed = true;
  } catch (error) {
    report.failure = {name: error instanceof Error ? error.name : "unknown", code: (error as {code?: unknown})?.code, message: (error instanceof Error ? error.message : "unknown").split(apiKey).join("[REDACTED]").slice(0, 700)};
  } finally {
    await Promise.all(apps.map(a => a.close()));
    const cleanup = await Promise.allSettled([...owned].map(async id => {
      try { await collection.doc(id).remove(); } catch (error) { if (!isMissingDocument(error)) throw error; }
      try { const r = await collection.doc(id).get(); assert.equal(r.data.length, 0); }
      catch (error) { if (!isMissingDocument(error)) throw error; }
    }));
    report.cleanup = cleanup.every(r => r.status === "fulfilled");
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.passed && report.cleanup ? 0 : 1);
  }
}
