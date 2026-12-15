import {afterEach,describe,expect,it,vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {buildLoginApp} from '../src/loginApp.js';
import {CloudBasePlayers,MemoryPlayers} from '../src/db/players.js';
import type {CloudBaseCollectionReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
const apps:FastifyInstance[]=[];
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(apps.splice(0).map(a=>a.close()));});
async function fixture(energy=3,recoverAt=1800000120000){
 let now=1800000000000;
 const players=new MemoryPlayers();
 await players.create({wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id:'p_10000002',kind:'player',playerId:'10000002',platform:'wechat',appId:'wx',openId:'ad-test',createdAt:1,lastLoginAt:1,
 assets:{coins:90,energy,energyMax:10,energyRecoverAt:energy===10?0:recoverAt},save:{highestClearedLevel:12,saveUpdatedAt:1}});
 const app=await buildLoginApp({players,providers:{},jwtSecret:'ad-test-only-secret-abcdefghijklmnopqrstuvwxyz',now:()=>now});apps.push(app);
 const token=app.jwt.sign({playerId:'10000002',platform:'wechat'});
 const claim=(claimId:unknown='claim-0001',auth=token,extra={})=>app.inject({method:'POST',url:'/v1/assets/energy/ad',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+auth},payload:{claimId,...extra}});
 return{players,app,token,claim,now:(v:number)=>now=v,row:async()=>(await players.getById('p_10000002'))!};
}
describe('ad energy grant',()=>{
 it('adds the fixed reward after recovery and preserves the existing recovery point',async()=>{
  const f=await fixture(3,1799999999000),r=await f.claim();expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({energy:7,energyMax:10,energyRecoverAt:1800000299000,adEnergyCount:1,adEnergyLimit:-1});
  expect((await f.row()).assets).toEqual({coins:90,energy:7,energyMax:10,energyRecoverAt:1800000299000});
  expect((await f.row()).save).toEqual({highestClearedLevel:12,saveUpdatedAt:1});
 });
 it('caps at ten, clears recovery when full, and consumes a completed full-energy claim once',async()=>{
  const f=await fixture(9);expect((await f.claim()).json()).toMatchObject({energy:10,energyRecoverAt:0,adEnergyCount:1});
  expect((await f.row()).assets).toMatchObject({energyFullAt:1800000000000});
  expect((await f.claim('claim-0002')).json()).toMatchObject({energy:10,adEnergyCount:2});
  expect((await f.claim('claim-0002')).json()).toMatchObject({energy:10,adEnergyCount:2});
 });
 it('deduplicates simultaneous copies and keeps the window across UTC+8 midnight',async()=>{
  const f=await fixture(0);f.now(Date.parse('2026-12-10T15:59:00Z'));
  const rs=await Promise.all([f.claim(),f.claim(),f.claim()]);expect(rs.every(r=>r.statusCode===200)).toBe(true);
  expect((await f.row()).assets).toMatchObject({energy:3});
  f.now(Date.parse('2026-12-10T16:01:00Z'));expect((await f.claim()).json()).toMatchObject({energy:3,adEnergyCount:0});
  expect((await f.claim('claim-next')).json()).toMatchObject({energy:6,adEnergyCount:1});
 });
 it('keeps the latest thirty-two completed IDs without imposing a viewing limit',async()=>{
  const f=await fixture(10);for(let i=0;i<40;i++)expect((await f.claim('claim-'+String(i).padStart(4,'0'))).statusCode).toBe(200);
  const rewards=(await f.row()).rewards as {adEnergy:{claimIds:string[];count:number}};
  expect(rewards.adEnergy.claimIds).toHaveLength(32);expect(rewards.adEnergy.claimIds[0]).toBe('claim-0008');expect(rewards.adEnergy.count).toBe(40);
  expect((await f.claim('claim-0039')).json()).toMatchObject({adEnergyCount:40,adEnergyLimit:-1});
  expect((await f.claim('claim-0000')).json()).toMatchObject({adEnergyCount:41});
 });
 it('does not lose different simultaneous claims even while energy remains capped',async()=>{
  const f=await fixture(10);const rs=await Promise.all([f.claim('claim-aaaa'),f.claim('claim-bbbb')]);expect(rs.map(r=>r.statusCode)).toEqual([200,200]);
  const state=(await f.row()).rewards?.adEnergy as {count:number;claimIds:string[]};expect(state.count).toBe(2);expect(state.claimIds.sort()).toEqual(['claim-aaaa','claim-bbbb']);
 });
 it('preserves simultaneous coins and start operations',async()=>{
  const f=await fixture(3);
  const rs=await Promise.all([f.claim(),f.app.inject({method:'POST',url:'/v1/assets/coins/apply',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+f.token},payload:{seq:1,opId:'coin-1-earned',kind:'reward',source:'ad',delta:30}}),f.app.inject({method:'POST',url:'/v1/runs/start',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+f.token},payload:{opId:'12345678-1234-4234-8234-123456789abc',levelId:'6'}})]);
  expect(rs.every(r=>r.statusCode===200)).toBe(true);expect((await f.row()).assets).toEqual({coins:120,energy:5,energyMax:10,energyRecoverAt:1800000120000});
  expect((await f.row()).recentOps).toEqual(['12345678-1234-4234-8234-123456789abc']);
 });
 it('rejects invalid bodies and foreign identities without creating reward records',async()=>{
  const f=await fixture();
  for(const value of ['',null,1,'short','abcdefgh_','x'.repeat(65)])expect((await f.claim(value)).statusCode).toBe(400);
  expect((await f.claim('claim-0001',f.token,{energy:999})).statusCode).toBe(400);
  expect((await f.app.inject({method:'POST',url:'/v1/assets/energy/ad',payload:{claimId:'claim-0001'}})).statusCode).toBe(401);
  expect((await f.claim('claim-0001',f.app.jwt.sign({playerId:'10000002',platform:'douyin'}))).statusCode).toBe(404);
  expect((await f.row()).rewards).toBeUndefined();
 });
 it('returns failure on exhausted uncommitted CAS rather than acknowledging a lost reward',async()=>{
  const f=await fixture();vi.spyOn(f.players,'updateAdEnergyIfUnchanged').mockResolvedValue(false);
  expect((await f.claim()).statusCode).toBe(500);expect((await f.row()).assets).toMatchObject({energy:3});
 });
 it('CloudBase CAS protects both energy and claim state and updates only owned fields',async()=>{
  const writes:{filter:unknown;patch:unknown}[]=[];
  const collection={where(filter:unknown){return{update(patch:unknown){writes.push({filter,patch});return Promise.resolve({updated:1});}};}} as unknown as CloudBaseCollectionReference;
  const store=new CloudBasePlayers(collection,'missing');
  const before={coins:90,energy:3,energyMax:10,energyRecoverAt:1800000120000},next={...before,energy:6};
  const prev={date:'2026-12-10',count:4,claimIds:['claim-prev']},reward={...prev,count:5,claimIds:['claim-prev','claim-next']};
  expect(await store.updateAdEnergyIfUnchanged('p_10000002',before,prev,next,reward)).toBe(true);
  expect(writes).toEqual([{filter:{_id:'p_10000002','assets.energy':3,'assets.energyRecoverAt':1800000120000,'assets.adminRevision':'missing','rewards.adEnergy.date':'2026-12-10','rewards.adEnergy.count':4},patch:{'assets.energy':6,'assets.energyRecoverAt':1800000120000,'rewards.adEnergy':reward}}]);
  await store.updateAdEnergyIfUnchanged('p_10000002',before,undefined,next,reward);
  expect(writes[1]!.filter).toEqual({_id:'p_10000002','assets.energy':3,'assets.energyRecoverAt':1800000120000,'assets.adminRevision':'missing','rewards.adEnergy':'missing'});
 });
});
