import { afterEach, describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { MemoryPlayers, type PlayerAssets } from '../src/db/players.js';
import { buildLoginApp } from '../src/loginApp.js';
const now = 1800000000000, step = 300000, initial = { coins: 17, energy: 10, energyMax: 10, energyRecoverAt: 0 };
const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(a => a.close())); });
async function fixture(assets: PlayerAssets = initial) {
    const players = new MemoryPlayers();
    for (const [platform, id, row] of [['wechat', '10000002', 'p_10000002'], ['douyin', '10000003', 'p_10000003']] as const)
        await players.create({ wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},kind: "player", _id: row, playerId: id, platform, appId: platform, openId: 'private-' + platform, createdAt: 1, lastLoginAt: 1, assets: { ...assets } });
    const app = await buildLoginApp({ jwtSecret: 'energy-test-only-abcdefghijklmnopqrstuvwxyz0123456789', players, providers: {}, now: () => now });
    apps.push(app);
    const token = (id = '10000002', platform = 'wechat') => app.jwt.sign({ playerId: id, platform });
    const get = () => app.inject({ method: 'GET', url: '/v1/assets', headers: {"x-miao-wallet-version":"2", authorization: 'Bearer ' + token() } });
    const start = (opId: string = randomUUID(), value = token(), levelId = '6') => app.inject({ method: 'POST', url: '/v1/runs/start', headers: {"x-miao-wallet-version":"2", authorization: 'Bearer ' + value }, payload: { opId, levelId } });
    return { players, app, token, get, start };
}
describe('card three protected recovery and energy debit', () => {
    it('starts full at nine and starts the first recovery point without changing coins', async () => { const f = await fixture(); const r = await f.start(); expect(r.statusCode).toBe(200); expect(r.json()).toEqual({ energy: 9, energyMax: 10, energyRecoverAt: now + step, cost: 1 }); expect((await f.players.getById('p_10000002'))?.assets).toMatchObject({ ...initial, energy: 9, energyRecoverAt: now + step }); });
    it('does not postpone an existing recovery point', async () => { const f = await fixture({ ...initial, energy: 8, energyRecoverAt: now + 10000 }); expect((await f.start()).json()).toEqual({ energy: 7, energyMax: 10, energyRecoverAt: now + 10000, cost: 1 }); });
    it('checks insufficient recovered energy before committing and never records a debit', async () => { const a = { ...initial, energy: 0, energyRecoverAt: now + step }; const f = await fixture(a); const r = await f.start(); expect(r.statusCode).toBe(402); expect(r.json()).toEqual({ code: 'INSUFFICIENT_ENERGY', energy: 0, energyMax: 10, energyRecoverAt: now + step }); expect((await f.players.getById('p_10000002'))?.assets).toEqual(a); expect((await f.players.getById('p_10000002'))?.recentOps).toBeUndefined(); });
    it('uses recovered fullness rather than the old value to start a new recovery point', async () => { const f = await fixture({ ...initial, energy: 9, energyRecoverAt: now - 1000 }); expect((await f.start()).json()).toEqual({ energy: 9, energyMax: 10, energyRecoverAt: now + step, cost: 1 }); });
    it('recovers before checking an old zero balance', async () => { const f = await fixture({ ...initial, energy: 0, energyRecoverAt: now }); expect((await f.start()).json()).toEqual({ energy: 0, energyMax: 10, energyRecoverAt: now + step, cost: 1 }); });
    it('lazily recovers a next point two minutes ago from five to six', async () => { const f = await fixture({ ...initial, energy: 5, energyRecoverAt: now - 120000 }); expect((await f.get()).json()).toMatchObject({ ...initial, energy: 6, energyRecoverAt: now + 180000 }); });
    it('counts six due points at 25 minutes and clamps only at the maximum', async () => { for (const energy of [0, 5]) {
        const f = await fixture({ ...initial, energy, energyRecoverAt: now - 25 * 60000 });
        expect((await f.get()).json()).toMatchObject({ ...initial, energy: energy === 0 ? 6 : 10, energyRecoverAt: energy === 0 ? now + step : 0 });
    } });
    it('does not write when full and only presents normalization for a missing schedule', async () => { const f = await fixture(); const write = vi.spyOn(f.players, 'updateEnergyIfUnchanged'); expect((await f.get()).json()).toMatchObject(initial); expect(write).not.toHaveBeenCalled(); const z = await fixture({ ...initial, energy: 3, energyRecoverAt: 0 }); expect((await z.get()).json()).toMatchObject({ ...initial, energy: 3, energyRecoverAt: now + step }); expect((await z.get()).json()).toMatchObject({ ...initial, energy: 3, energyRecoverAt: now + step }); expect((await z.players.getById('p_10000002'))?.assets).toMatchObject({ ...initial, energy: 3, energyRecoverAt: 0 }); });
    it('same operation in parallel deducts once and duplicate returns current rather than original balance', async () => { const f = await fixture(), op = randomUUID(); const rs = await Promise.all(Array.from({ length: 8 }, () => f.start(op))); expect(rs.map(r => r.statusCode)).toEqual(Array(8).fill(200)); expect((await f.players.getById('p_10000002'))?.recentOps).toEqual([op]); await f.start(); expect((await f.start(op)).json<{
        energy: number;
    }>().energy).toBe(8); });
    it('concurrent GET recovery cannot overwrite one debit', async () => { const f = await fixture({ ...initial, energy: 5, energyRecoverAt: now - 120000 }); const rs = await Promise.all([f.start(), ...Array.from({ length: 8 }, () => f.get())]); expect(rs.map(r => r.statusCode)).toEqual(Array(9).fill(200)); expect((await f.players.getById('p_10000002'))?.assets).toMatchObject({ ...initial, energy: 5, energyRecoverAt: now + 180000 }); });
    it('concurrent different operations never make energy negative', async () => { const f = await fixture({ ...initial, energy: 1, energyRecoverAt: now + step }); const rs = await Promise.all([f.start(), f.start()]); expect(rs.map(r => r.statusCode).sort()).toEqual([200, 402]); expect(((await f.players.getById('p_10000002'))?.assets as PlayerAssets).energy).toBe(0); });
    it('retains only eight operations and isolates the same op across platforms', async () => { const f = await fixture(), ops = Array.from({ length: 9 }, () => randomUUID()); for (const op of ops)
        expect((await f.start(op)).statusCode).toBe(200); expect((await f.players.getById('p_10000002'))?.recentOps).toEqual(ops.slice(-8)); expect((await f.start(ops[0], f.token('10000003', 'douyin'))).json<{
        energy: number;
    }>().energy).toBe(9); });
    it('rejects caller identity, malformed IDs and missing or expired JWT before mutations', async () => { const f = await fixture(); expect((await f.app.inject({ method: 'POST', url: '/v1/runs/start', payload: { opId: randomUUID(), levelId: '1' } })).statusCode).toBe(401); for (const payload of [{ opId: 'bad', levelId: '1' }, { opId: randomUUID(), levelId: '' }, { opId: randomUUID(), levelId: '1', playerId: '10000003' }]) {
        expect((await f.app.inject({ method: 'POST', url: '/v1/runs/start', headers: {"x-miao-wallet-version":"2", authorization: 'Bearer ' + f.token() }, payload })).statusCode).toBe(400);
    } expect((await f.start(randomUUID(), f.app.jwt.sign({ playerId: '10000002', platform: 'wechat', exp: 1 }))).statusCode).toBe(401); });
    it('missing player, database failure and exhausted write contention are not insufficient energy', async () => { const f = await fixture(); expect((await f.start(randomUUID(), f.token('10000009'))).statusCode).toBe(500); vi.spyOn(f.players, 'updateEnergyIfUnchanged').mockResolvedValue(false); expect((await f.start()).statusCode).toBe(500); vi.spyOn(f.players, 'getById').mockRejectedValue(Error('database unavailable')); expect((await f.get()).statusCode).toBe(500); });
    it('normalizes UUID case so a textual case change cannot debit the same operation twice',async()=>{const f=await fixture(),op=randomUUID();await f.start(op.toUpperCase());expect((await f.start(op.toLowerCase())).json<{energy:number}>().energy).toBe(9);});

    it('keeps tutorial starts free across retries and zero energy on both platforms', async () => {
        const f = await fixture({ ...initial, energy: 0, energyRecoverAt: now + step });
        const write = vi.spyOn(f.players, 'updateEnergyIfUnchanged');
        for (const [id, platform] of [['10000002', 'wechat'], ['10000003', 'douyin']]) {
            const before = await f.players.getById('p_' + id);
            for (const level of ['1', '2', '3', '4', '5', '5']) {
                const r = await f.start(randomUUID(), f.token(id, platform), level);
                expect(r.statusCode).toBe(200);
                expect(r.json()).toEqual({ cost: 0, energy: 0, energyMax: 10, energyRecoverAt: now + step });
            }
            expect(await f.players.getById('p_' + id)).toEqual(before);
        }
        expect(write).not.toHaveBeenCalled();
    });
    it('leaves full energy intact through five and charges only once for level six', async () => {
        const f = await fixture();
        const op = randomUUID();
        expect((await f.start(randomUUID(), f.token(), '5')).json()).toMatchObject({cost:0, energy:10, energyRecoverAt:0});
        for (let i = 0; i < 2; i++) {
            expect((await f.start(op, f.token(), '6')).json()).toMatchObject({cost:1, energy:9, energyRecoverAt:now+step});
        }
        expect((await f.players.getById('p_10000002'))?.recentOps).toEqual([op]);
    });
    it('preserves natural recovery and does not waive a paid level with a tutorial suffix', async () => {
        const f = await fixture({...initial, energy:2, energyRecoverAt:now - 1000});
        expect((await f.start(randomUUID(),f.token(),'1')).json()).toMatchObject({cost:0,energy:3,energyRecoverAt:now+step-1000});
        expect((await f.start(randomUUID(),f.token(),'15')).json()).toMatchObject({cost:1,energy:2,energyRecoverAt:now+step-1000});
    });
});

describe('durable run debit receipts', () => {
    async function runs(assets: PlayerAssets = initial) {
        const f = await fixture(assets);
        const post = (opId: string, runSeq: number, levelId = '6') => f.app.inject({
            method: 'POST', url: '/v1/runs/start',
            headers: {'x-miao-wallet-version': '2', authorization: 'Bearer ' + f.token()},
            payload: {opId, runSeq, levelId}
        });
        return {...f, post};
    }
    it('returns the current cursor on a refused first run without recording a debit', async () => {
        const f = await runs({...initial, energy:0, energyRecoverAt:now+step});
        const r = await f.post(randomUUID(), 1);
        expect(r.statusCode).toBe(402);
        expect(r.json()).toMatchObject({code:'INSUFFICIENT_ENERGY', runSeq:0, energy:0});
        expect((await f.players.getById('p_10000002'))?.recentOps).toBeUndefined();
    });
    it('replies to lost acknowledgements and rejects a replay after the eight id window', async () => {
        const f = await runs(), op = randomUUID();
        const first = await Promise.all([f.post(op, 1), f.post(op, 1)]);
        for (const r of first) expect(r.json()).toMatchObject({energy: 9, runSeq: 1});
        for (let i = 2; i <= 9; i++) expect((await f.post(randomUUID(), i)).statusCode).toBe(200);
        expect((await f.get()).json()).toMatchObject({energy: 1, runSeq: 9});
        expect((await f.post(op, 1)).json()).toMatchObject({code: 'RUN_SEQUENCE_STALE', runSeq: 9, energy: 1});
        expect((await f.get()).json()).toMatchObject({energy: 1, runSeq: 9});
    });
    it('serializes competing starts and keeps older clients and free levels safe', async () => {
        const f = await runs();
        expect((await f.post(randomUUID(), 0)).statusCode).toBe(400);
        expect((await f.post(randomUUID(), 1, '5')).json()).toMatchObject({energy: 10, cost: 0});
        const rs = await Promise.all([f.post(randomUUID(), 1), f.post(randomUUID(), 1)]);
        expect(rs.map(r => r.statusCode).sort()).toEqual([200, 409]);
        expect(rs.find(r=>r.statusCode===409)?.json()).toMatchObject({code:'RUN_SEQUENCE_CONFLICT',runSeq:1});
        expect((await f.start()).json()).toMatchObject({energy: 8, runSeq: 2});
        expect((await f.post(randomUUID(), 3)).json()).toMatchObject({energy: 7, runSeq: 3});
    });
});
