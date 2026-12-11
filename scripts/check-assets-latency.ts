import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import cloudbase from '@cloudbase/js-sdk';
import { CloudBasePlayers, type PlayerAssets } from '../src/db/players.js';
import { buildLoginApp } from '../src/loginApp.js';
import type { CloudBaseDatabase } from '../src/infrastructure/persistence/CloudBaseDatabase.js';
if (!process.argv.includes('--apply')) {
  console.log(JSON.stringify({dryRun: true, endpoint: 'https://api-test.sujiegame.com', collection: 'rebuild_miao_players', scope: 'one temporary probe only; no real players or counter; removed in finally'}));
} else {
  const env = process.env;
  assert.equal(env.CLOUDBASE_ENV_ID, 'cloud1-d3guut2kr1085b24f');
  const apiKey = env.CLOUDBASE_API_KEY || env.CLOUDBASE_APIKEY || env.TCB_API_KEY;
  assert.ok(env.CLOUDBASE_REGION && apiKey && env.JWT_SECRET && env.CLOUDBASE_DATABASE_INSTANCE && env.CLOUDBASE_DATABASE_NAME);
  const db = cloudbase.init({env: env.CLOUDBASE_ENV_ID, region: env.CLOUDBASE_REGION, accessKey: apiKey, timeout: 5000})
    .database({instance: env.CLOUDBASE_DATABASE_INSTANCE, database: env.CLOUDBASE_DATABASE_NAME}) as CloudBaseDatabase;
  const collection = db.collection('rebuild_miao_players'), store = new CloudBasePlayers(collection, db.command.exists!(false), db.command);
  const identity = {platform: 'wechat' as const, appId: 'probe-only', openId: 'section4-latency-' + randomUUID()};
  const playerId = String(randomInt(90000000, 99999999)), id = "p_" + playerId;
  const app = await buildLoginApp({jwtSecret: env.JWT_SECRET, players: store, providers: {}});
  const local = process.argv.includes('--local');
  const host = local ? '127.0.0.1' : 'api-test.sujiegame.com';
  const ip = local ? host : (await resolve4(host))[0]!;
  let port = 443;
  if (local) {
    await app.listen({host, port: 0});
    const address = app.server.address(); assert.ok(address && typeof address === 'object'); port = address.port;
  }
  const request = local ? httpRequest : httpsRequest;
  const token = app.jwt.sign({playerId, platform: 'wechat'}, {expiresIn: '5m'});
  const report: {endpoint: string; samples: {kind: string; serverMs: number | null; e2eMs: number; status: number}[]; cleanup: boolean; passed: boolean; failure?: string} = {endpoint: (local ? 'http://' : 'https://') + host + (local ? ':' + port : '') + '/v1/assets', samples: [], cleanup: false, passed: false};
  try {
    assert.equal((await collection.where({kind: "player", playerId, platform: 'wechat'}).count()).total, 0);
    await store.create({kind: "player", _id: id, playerId, ...identity, createdAt: 123, lastLoginAt: 456});
    for (const kind of ['steady', 'due']) {
      for (let n = 0; n < 5; n++) {
        const assets: PlayerAssets = {coins: 17, energy: kind === 'due' ? 0 : 10, energyMax: 10, energyRecoverAt: kind === 'due' ? Date.now() - 1000 : 0};
        await collection.where({_id: id}).update({assets, recentOps: []});
        const begin = performance.now();
        const response = await new Promise<{status: number; body: PlayerAssets; serverMs: number | null}>((resolve, reject) => {
          const req = request({hostname: ip, servername: host, port, path: '/v1/assets', method: 'GET', headers: {host, authorization: 'Bearer ' + token}, timeout: 15000}, res => {
            let body = ''; res.setEncoding('utf8'); res.on('data', part => {body += part;});
            res.on('end', () => {try {
              const match = /^app;dur=(\d+(?:\.\d+)?)$/.exec(String(res.headers['server-timing'] ?? ''));
              resolve({status: res.statusCode ?? 0, body: JSON.parse(body) as PlayerAssets, serverMs: match ? Number(match[1]) : null});
            } catch { reject(Error('INVALID_JSON')); }}); res.on('error', reject);
          }); req.on('error', reject); req.on('timeout', () => req.destroy(Error('TIMEOUT'))); req.end();
        });
        report.samples.push({kind, status: response.status, serverMs: response.serverMs, e2eMs: Number((performance.now() - begin).toFixed(2))});
        assert.equal(response.status, 200);
        if (!process.argv.includes("--allow-missing-server-timing")) assert.ok(response.serverMs !== null && Number.isFinite(response.serverMs) && response.serverMs >= 0, "Server processing time missing");
        assert.equal(response.body.coins, 17);
        assert.equal(response.body.energy, kind === 'due' ? 1 : 10);
        assert.deepEqual((await store.getById(id))?.assets, response.body);
      }
    }
    report.passed = true;
  } catch (error) {
    report.failure = error instanceof Error ? error.name : 'unknown'; process.exitCode = 1;
  } finally {
    const row = await store.getById(id);
    if (row?.appId === identity.appId && row.openId === identity.openId) await collection.doc(id).remove();
    report.cleanup = !await store.getById(id);
    await app.close();
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.passed && report.cleanup ? 0 : 1);
  }
}
