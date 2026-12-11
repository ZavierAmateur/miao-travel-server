import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {CloudBasePlayers, MemoryPlayers, type PlayerAssets} from '../src/db/players.js';
import type {CloudBaseCollectionReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
import {buildLoginApp} from '../src/loginApp.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); });
async function fixture() {
  const players = new MemoryPlayers();
  await players.create({_id:'p_10000002',kind:'player',playerId:'10000002',platform:'wechat',appId:'wx',openId:'gold-test',createdAt:1,lastLoginAt:1,
    assets:{coins:100,energy:10,energyMax:10,energyRecoverAt:0}});
  const app = await buildLoginApp({jwtSecret:'gold-test-only-abcdefghijklmnopqrstuvwxyz0123456789',players,providers:{},now:()=>1800000000000});
  apps.push(app);
  const token=app.jwt.sign({playerId:'10000002',platform:'wechat'});
  const sync=(body:unknown,auth=token)=>app.inject({method:'POST',url:'/v1/assets/coins',headers:{authorization:'Bearer '+auth},payload:body as object});
  return {players,app,token,sync};
}
describe('cumulative coin target',()=>{
  it('takes the maximum without adding delta, and never lowers or duplicates a target',async()=>{
    const f=await fixture();
    for(const balance of [130,130,120]){
      const r=await f.sync({balance,delta:10});
      expect(r.statusCode).toBe(200);expect(r.json()).toEqual({coins:130,sevenSignCoins:0});
    }
    expect((await f.players.getById('p_10000002'))?.assets).toEqual({coins:130,energy:10,energyMax:10,energyRecoverAt:0});
    expect((await f.players.getById('p_10000002'))?.recentOps).toBeUndefined();
  });
  it('preserves the greatest concurrently arriving target',async()=>{
    const f=await fixture();
    const responses=await Promise.all([f.sync({balance:110}),f.sync({balance:130}),f.sync({balance:120})]);
    expect(responses.every(r=>r.statusCode===200)).toBe(true);
    expect(((await f.players.getById('p_10000002'))?.assets as PlayerAssets).coins).toBe(130);
  });
  it('does not overwrite a concurrent energy debit or its operation history',async()=>{
    const f=await fixture(),opId='12345678-1234-4234-8234-123456789abc';
    const rs=await Promise.all([f.sync({balance:130}),f.app.inject({method:'POST',url:'/v1/runs/start',headers:{authorization:'Bearer '+f.token},payload:{opId,levelId:'6'}})]);
    expect(rs.map(r=>r.statusCode)).toEqual([200,200]);
    const row=await f.players.getById('p_10000002');
    expect(row?.assets).toEqual({coins:130,energy:9,energyMax:10,energyRecoverAt:1800000300000});
    expect(row?.recentOps).toEqual([opId]);
  });
  it('does not write a target below the cloud balance',async()=>{
    const f=await fixture(),write=vi.spyOn(f.players,'updateCoinsIfUnchanged');
    expect((await f.sync({balance:90})).json()).toEqual({coins:100,sevenSignCoins:0});expect(write).not.toHaveBeenCalled();
  });
  it('validates numbers and clamps only valid integer targets',async()=>{
    const f=await fixture();
    for(const body of [{balance:1.5},{balance:'130'},{balance:null},{},{balance:Number.MAX_SAFE_INTEGER+1},{balance:130,delta:-1},{balance:130,playerId:'10000003'}])
      expect((await f.sync(body)).statusCode).toBe(400);
    expect((await f.sync({balance:-5})).json()).toEqual({coins:100,sevenSignCoins:0});
    expect((await f.sync({balance:100000000})).json()).toEqual({coins:99999999,sevenSignCoins:0});
  });
  it('rejects missing JWT and unknown or mismatched players before mutating',async()=>{
    const f=await fixture();
    expect((await f.app.inject({method:'POST',url:'/v1/assets/coins',payload:{balance:130}})).statusCode).toBe(401);
    expect((await f.sync({balance:130},f.app.jwt.sign({playerId:'10000002',platform:'douyin'}))).statusCode).toBe(404);
    expect((await f.sync({balance:130},f.app.jwt.sign({playerId:'10000009',platform:'wechat'}))).statusCode).toBe(404);
    expect(((await f.players.getById('p_10000002'))?.assets as PlayerAssets).coins).toBe(100);
  });
  it('retries read/conditional-write conflicts and reports exhausted contention',async()=>{
    const f=await fixture(),write=vi.spyOn(f.players,'updateCoinsIfUnchanged');
    write.mockResolvedValueOnce(false);
    expect((await f.sync({balance:130})).json()).toEqual({coins:130,sevenSignCoins:0});
    write.mockResolvedValue(false);
    expect((await f.sync({balance:140})).statusCode).toBe(500);
    expect(((await f.players.getById('p_10000002'))?.assets as PlayerAssets).coins).toBe(130);
  });
  it('CloudBase compare-and-set changes only coins and protects the old balance',async()=>{
    const writes:unknown[]=[];
    const collection={where(filter:unknown){return{update(patch:unknown){writes.push({filter,patch});return Promise.resolve({updated:1});}};}} as unknown as CloudBaseCollectionReference;
    const store=new CloudBasePlayers(collection);
    expect(await store.updateCoinsIfUnchanged('p_10000002',100,130)).toBe(true);
    expect(writes).toEqual([{filter:{_id:'p_10000002','assets.coins':100},patch:{'assets.coins':130}}]);
  });
});
