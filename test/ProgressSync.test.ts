import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {CloudBasePlayers, MemoryPlayers} from '../src/db/players.js';
import type {CloudBaseCollectionReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
import {buildLoginApp} from '../src/loginApp.js';

const apps: FastifyInstance[]=[];
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(apps.splice(0).map(app=>app.close()));});
async function fixture(){
 const players=new MemoryPlayers();
 await players.create({wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id:'p_10000002',kind:'player',playerId:'10000002',platform:'wechat',appId:'wx',openId:'progress',createdAt:1,lastLoginAt:1,
  assets:{coins:100,energy:10,energyMax:10,energyRecoverAt:0}});
 const app=await buildLoginApp({jwtSecret:'progress-only-test-abcdefghijklmnopqrstuvwxyz0123456789',players,providers:{},now:()=>1800000000000});apps.push(app);
 const token=app.jwt.sign({playerId:'10000002',platform:'wechat'});
 const sync=(value:unknown,auth=token)=>app.inject({method:'POST',url:'/v1/saves/sync',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+auth},payload:value as object});
 return{players,app,token,sync};
}
describe('highest cleared campaign progress',()=>{
 it('initializes missing save and returns the greatest confirmed value for duplicate or old targets',async()=>{
  const f=await fixture();
  expect((await f.sync({highestClearedLevel:0})).json()).toEqual({highestClearedLevel:0,saveUpdatedAt:1800000000000});
  for(const level of [12,12,8]){
   const response=await f.sync({highestClearedLevel:level});expect(response.statusCode).toBe(200);
   expect(response.json()).toEqual({highestClearedLevel:12,saveUpdatedAt:1800000000000});
  }
 });
 it('merges competing first writes and concurrent assets without touching their sibling fields',async()=>{
  const f=await fixture(),opId='12345678-1234-4234-8234-123456789abc';
  const rs=await Promise.all([f.sync({highestClearedLevel:12}),f.sync({highestClearedLevel:8}),f.sync({highestClearedLevel:13}),
   f.app.inject({method:'POST',url:'/v1/assets/coins/apply',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+f.token},payload:{seq:1,opId:'coin-1-earned',kind:'reward',source:'ad',delta:30}}),
   f.app.inject({method:'POST',url:'/v1/runs/start',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+f.token},payload:{opId,levelId:'6'}})]);
  expect(rs.map(r=>r.statusCode)).toEqual([200,200,200,200,200]);
  const row=await f.players.getById('p_10000002');
  expect(row?.save).toEqual({highestClearedLevel:13,saveUpdatedAt:1800000000000});
  expect(row?.assets).toEqual({coins:130,energy:9,energyMax:10,energyRecoverAt:1800000300000});expect(row?.recentOps).toEqual([opId]);
 });
 it('accepts only bounded safe integers, ignores extra body fields and never stores star',async()=>{
  const f=await fixture();
  for(const body of [{},{highestClearedLevel:'12'},{highestClearedLevel:-1},{highestClearedLevel:1.5},{highestClearedLevel:100000},{highestClearedLevel:null},[]])
   expect((await f.sync(body)).statusCode).toBe(400);
  expect((await f.sync({highestClearedLevel:99999,star:999,playerId:'10000003'})).statusCode).toBe(200);
  expect((await f.players.getById('p_10000002'))?.save).toEqual({highestClearedLevel:99999,saveUpdatedAt:1800000000000});
  expect(await f.players.getById('p_10000003')).toBeUndefined();
 });
 it('requires a valid JWT and its exact player platform',async()=>{
  const f=await fixture();
  expect((await f.app.inject({method:'POST',url:'/v1/saves/sync',payload:{highestClearedLevel:12}})).statusCode).toBe(401);
  for(const identity of [{playerId:'10000002',platform:'douyin'},{playerId:'10000009',platform:'wechat'}])
   expect((await f.sync({highestClearedLevel:12},f.app.jwt.sign(identity))).statusCode).toBe(404);
  expect((await f.players.getById('p_10000002'))?.save).toBeUndefined();
 });
 it('does not write a lower target and re-reads after exhausted CAS attempts',async()=>{
  const f=await fixture();await f.sync({highestClearedLevel:12});
  const write=vi.spyOn(f.players,'updateProgressIfUnchanged');
  await f.sync({highestClearedLevel:8});expect(write).not.toHaveBeenCalled();
  write.mockResolvedValue(false);
  expect((await f.sync({highestClearedLevel:13})).statusCode).toBe(500);expect(write).toHaveBeenCalledTimes(3);
  write.mockRestore();
  const original=f.players.updateProgressIfUnchanged.bind(f.players);let attempts=0;
  vi.spyOn(f.players,'updateProgressIfUnchanged').mockImplementation(async(id,before,next)=>{
   if(++attempts===3)await original(id,before,{...next,highestClearedLevel:15});return false;
  });
  expect((await f.sync({highestClearedLevel:14})).json()).toEqual({highestClearedLevel:15,saveUpdatedAt:1800000000000});
 });
 it('CloudBase initializes only a missing save and CAS protects both old progress and timestamp',async()=>{
  const writes:unknown[]=[];const missing={exists:false};
  const collection={where(filter:unknown){return{update(patch:unknown){writes.push({filter,patch});return Promise.resolve({updated:1});}};}} as unknown as CloudBaseCollectionReference;
  const store=new CloudBasePlayers(collection,missing),next={highestClearedLevel:12,saveUpdatedAt:8};
  expect(await store.updateProgressIfUnchanged('p_10000002',undefined,next)).toBe(true);
  expect(await store.updateProgressIfUnchanged('p_10000002',{highestClearedLevel:8,saveUpdatedAt:5},next)).toBe(true);
  expect(await store.updateProgressIfUnchanged('p_10000002',next,{highestClearedLevel:0,saveUpdatedAt:9,progressRevision:1})).toBe(true);
  expect(writes.pop()).toEqual({filter:{_id:'p_10000002','save.highestClearedLevel':12,'save.saveUpdatedAt':8},patch:{'save.highestClearedLevel':0,'save.saveUpdatedAt':9,'save.progressRevision':1}});
  expect(writes).toEqual([
   {filter:{_id:'p_10000002',save:missing},patch:{save:next}},
   {filter:{_id:'p_10000002','save.highestClearedLevel':8,'save.saveUpdatedAt':5},patch:{'save.highestClearedLevel':12,'save.saveUpdatedAt':8}}
  ]);
 });
});

it('GM只重置本人，同版本重试和迟到的通关都不能覆盖新版',async()=>{
 const f=await fixture();
 await f.sync({highestClearedLevel:18});
 const reset={resetTutorial:true,highestClearedLevel:0,progressRevision:0};
 expect((await f.sync(reset,'invalid')).statusCode).toBe(401);
 expect((await f.sync({...reset,progressRevision:-1})).statusCode).toBe(400);
 expect((await f.sync({...reset,highestClearedLevel:10})).statusCode).toBe(400);
 expect((await f.sync(reset)).json()).toMatchObject({highestClearedLevel:0,progressRevision:1});
 expect((await f.sync({highestClearedLevel:1,progressRevision:1})).json()).toMatchObject({highestClearedLevel:1,progressRevision:1});
 for(const data of [reset,{highestClearedLevel:20},{highestClearedLevel:20,progressRevision:0}]){
  expect((await f.sync(data)).json()).toMatchObject({highestClearedLevel:1,progressRevision:1});
 }
});
