import cloudbase from "@cloudbase/js-sdk";
import { randomUUID, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { CloudBasePlayers, isDuplicateKey, PLAYER_ID_COUNTER, isNumericPlayerId } from "../src/db/players.js";
import {
  isMissingDocument,
  isMissingCollection,
} from "../src/infrastructure/persistence/CloudBaseErrors.js";
import { hashPlatformIdentity } from "../src/infrastructure/persistence/IdentityHash.js";
import { buildLoginApp } from "../src/loginApp.js";
import type { CloudBaseCollectionReference } from "../src/infrastructure/persistence/CloudBaseDatabase.js";
import type { CloudBaseDatabase } from "../src/infrastructure/persistence/CloudBaseDatabase.js";

const collectionName = "rebuild_miao_players";
if (!process.argv.includes("--apply")) {
  console.log(
    JSON.stringify({
      dryRun: true,
      collection: collectionName,
      writes: "temporary login probe identities only; --apply to execute",
    }),
  );
} else {
  const env = process.env;
  const apiKey =
    env.CLOUDBASE_API_KEY || env.CLOUDBASE_APIKEY || env.TCB_API_KEY;
  if (
    !env.CLOUDBASE_ENV_ID ||
    !env.CLOUDBASE_REGION ||
    !apiKey ||
    !env.CLOUDBASE_DATABASE_INSTANCE ||
    !env.CLOUDBASE_DATABASE_NAME
  )
    throw new Error("Missing CloudBase probe settings");
  const database = cloudbase
    .init({
      env: env.CLOUDBASE_ENV_ID,
      region: env.CLOUDBASE_REGION,
      accessKey: apiKey,
      timeout: 5000,
    })
    .database({
      instance: env.CLOUDBASE_DATABASE_INSTANCE,
      database: env.CLOUDBASE_DATABASE_NAME,
    }) as CloudBaseDatabase;
  const collection = database.collection(collectionName);
  const probe = "login-probe-" + randomUUID(),
    identity = {
      platform: "wechat" as const,
      appId: "probe-only",
      openId: probe,
    };
  const id = hashPlatformIdentity(identity),
    duplicateId = hashPlatformIdentity({
      ...identity,
      openId: probe + "-duplicate",
    });
  const counterProbe = probe + "-counter";
  const legacyId = hashPlatformIdentity({ ...identity, openId: probe + "-legacy" });
  // Rewrite only the counter document key in this test adapter, not production.
  // Real CloudBase operations run unchanged; the real sequence/first number is untouched.
  const mapCounter = (data: object): object => {
    const value = data as Record<string, unknown>;
    return value._id === PLAYER_ID_COUNTER ? { ...value, _id: counterProbe } : data;
  };
  const probeCollection: CloudBaseCollectionReference = {
    add: (data: object) => collection.add(mapCounter(data)),
    doc: (id: string) => collection.doc(id === PLAYER_ID_COUNTER ? counterProbe : id),
    where: (query: object) => collection.where(mapCounter(query)),
    aggregate: () => collection.aggregate(),
  };
  if (!database.command.exists) throw new Error("CloudBase exists query unavailable");
  const store = new CloudBasePlayers(probeCollection, database.command.exists(false));
  const report: Record<string, unknown> = {
    collection: collectionName,
    probeId: probe,
    checks: {},
  };
  const checks = report.checks as Record<string, unknown>;
  let app: Awaited<ReturnType<typeof buildLoginApp>> | undefined;
  try {
    try {
      await collection.doc(id).get();
      throw new Error("Probe identity already exists");
    } catch (error) {
      if (isMissingCollection(error)) {
        if (!database.createCollection)
          throw new Error("SDK cannot create isolated login collection");
        await database.createCollection(collectionName);
      } else if (!isMissingDocument(error)) throw error;
    }
    try {
      await collection.doc(id).get();
      throw new Error("Missing document read unexpectedly succeeded");
    } catch (error) {
      assert.ok(isMissingDocument(error));
      checks.missingDocument = {
        passed: true,
        code: (error as { code?: unknown }).code,
      };
    }
    const time = Date.now();
    await store.create({
      _id: duplicateId,
      ...identity,
      openId: probe + "-duplicate",
      createdAt: time,
      lastLoginAt: time,
    });
    try {
      await store.create({
        _id: duplicateId,
        ...identity,
        openId: probe + "-duplicate",
        createdAt: time,
        lastLoginAt: time,
      });
      throw new Error("Duplicate create unexpectedly succeeded");
    } catch (error) {
      checks.duplicateKey = {
        message: (error instanceof Error ? error.message : "unknown")
          .split(apiKey)
          .join("[REDACTED]")
          .slice(0, 1500),
        passed: isDuplicateKey(error),
        code: (error as { code?: unknown }).code,
      };
      assert.ok(isDuplicateKey(error));
    }
    app = await buildLoginApp({
      jwtSecret: randomBytes(48).toString("base64url"),
      players: store,
      providers: {
        wechat: {
          platform: "wechat",
          appId: identity.appId,
          resolve: (code: string) => Promise.resolve({ openId: code === "probe-legacy" ? probe + "-legacy" : identity.openId }),
        },
      },
    });
    const replies = await Promise.all([
      app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { platform: "wechat", code: "probe-fresh-A" },
      }),
      app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { platform: "wechat", code: "probe-fresh-B" },
      }),
    ]);
    assert.deepEqual(
      replies.map((reply) => reply.statusCode),
      [200, 200],
    );
    assert.equal(
      new Set(
        replies.map((reply) => reply.json<{ playerId: string }>().playerId),
      ).size,
      1,
    );
    assert.equal(
      replies.filter((reply) => reply.json<{ isNew: boolean }>().isNew).length,
      1,
    );
    const saved = await store.getById(id);
    assert.equal(saved?.openId, probe);
    assert.equal(saved?.platform, "wechat");
    const count = await collection.where({ _id: id }).count();
    assert.equal(count.total, 1);
    checks.concurrentLogin = {
      passed: true,
      documents: count.total,
      statusCodes: replies.map((reply) => reply.statusCode),
    };
    assert.equal("assets" in saved, false);
    assert.equal("energy" in saved, false);
    checks.identityOnly = { passed: true };
    const truePlayerId = replies[0].json<{ playerId: string }>().playerId;
    assert.ok(isNumericPlayerId(truePlayerId));
    assert.notEqual(truePlayerId, "10000001");
    assert.equal(saved?.playerId, truePlayerId);
    const secondStore = new CloudBasePlayers(probeCollection, database.command.exists(false));
    const allocated = await Promise.all(Array.from({ length: 8 }, (_, index) => (index % 2 ? store : secondStore).allocatePlayerId()));
    assert.equal(new Set(allocated).size, allocated.length);
    assert.ok(allocated.every(value => isNumericPlayerId(value) && Number(value) >= 10000002));
    assert.ok(!allocated.includes(truePlayerId));
    checks.numericPlayerIds = { passed: true, playerId: truePlayerId, uniqueConcurrentAllocations: allocated.length, reservedFirstNumberSkipped: true, realCounterTouched: false };
    await store.create({ _id: legacyId, ...identity, openId: probe + "-legacy", createdAt: 123, lastLoginAt: 123 });
    const legacyApp = app;
    const legacyReplies = await Promise.all([0, 1].map(() => legacyApp.inject({ method: "POST", url: "/v1/auth/login", payload: { platform: "wechat", code: "probe-legacy" } })));
    assert.deepEqual(legacyReplies.map(reply => reply.statusCode), [200, 200]);
    const legacyIds = legacyReplies.map(reply => reply.json<{ playerId: string }>().playerId);
    assert.equal(new Set(legacyIds).size, 1);
    assert.ok(isNumericPlayerId(legacyIds[0]));
    assert.equal((await store.getById(legacyId))?.createdAt, 123);
    checks.existingTestIdentityAssignment = { passed: true, playerId: legacyIds[0], concurrentStable: true };

    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.failure = {
      name: error instanceof Error ? error.name : "unknown",
      code: (error as { code?: unknown })?.code,
    };
    process.exitCode = 1;
  } finally {
    await app?.close();
    const cleanup = await Promise.allSettled([
      collection.doc(id).remove(),
      collection.doc(duplicateId).remove(),
      collection.doc(legacyId).remove(),
      collection.doc(counterProbe).remove(),
    ]);
    const cleanupPassed = cleanup.map(
      (result) =>
        result.status === "fulfilled" || isMissingDocument(result.reason),
    );
    report.cleanup = cleanupPassed;
    if (!cleanupPassed.every(Boolean)) process.exitCode = 1;
    console.log(JSON.stringify(report, null, 2));
    process.exit(process.exitCode || 0);
  }
}
