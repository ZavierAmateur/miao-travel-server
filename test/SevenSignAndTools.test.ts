import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {CloudBasePlayers, MemoryPlayers} from '../src/db/players.js';
import type {CloudBaseCollectionReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
import {grantTools} from '../src/domain/rewards/RewardAssetsService.js';
import {buildLoginApp} from '../src/loginApp.js';
const apps: FastifyInstance[]=[];
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(apps.splice(0).map(a=>a.close()));});
async function fixture(progress=0, extra:Record<string,unknown>={}) {
 let time=Date.parse('2026-12-10T15:59:00Z');
 const players=new MemoryPlayers();
 const row={wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id:'p_10000002',kind:'player' as const,playerId:'10000002',platform:'wechat' as const,appId:'wx',openId:'seven',createdAt:1,lastLoginAt:1,
 assets:{coins:100,energy:3,energyMax:10,energyRecoverAt:time+120000},save:{highestClearedLevel:12},
 rewards:{adEnergy:{date:'2026-12-10',count:2,claimIds:['ad-prior']},sevenSign:{progress,lastDate:'2026-12-09',firstSevenGot:false}},...extra};
 if(Object.hasOwn(extra,'assets') && extra.assets===undefined)delete (row as Partial<typeof row>).assets;
 await players.create(row);
 const app=await buildLoginApp({players,providers:{},jwtSecret:'seven-only-test-abcdefghijklmnopqrstuvwxyz',now:()=>time});apps.push(app);
 const token=app.jwt.sign({playerId:'10000002',platform:'wechat'});
 const post=(url:string,payload:object={},auth=token)=>app.inject({method:'POST',url,headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+auth},payload});
 const sign=()=>post('/v1/checkin/seven',{businessDate:new Date(time+8*3600000).toISOString().slice(0,10)});
 const get=()=>app.inject({method:'GET',url:'/v1/assets',headers:{"x-miao-wallet-version":"2",authorization:'Bearer '+token}});
 return{players,app,post,sign,get,token,time:(n:number)=>time=n,row:async()=>(await players.getById('p_10000002'))!};
}
describe('seven-day checkin and common tools',()=>{
 it('grants signin coins and concurrent duplicate claims return complete 409 snapshots',async()=>{
  const f=await fixture();const rs=await Promise.all([f.sign(),f.sign(),f.sign(),f.sign(),f.sign()]);
  expect(rs.map(r=>r.statusCode).sort()).toEqual([200,409,409,409,409]);
  for(const r of rs)expect(r.json()).toMatchObject({sevenSignProgress:1,sevenSignTodayState:1,firstSevenGot:false,date:'2026-12-10',coins:200,energy:3,energyMax:10,tools:{undo:0,refresh:0,hint:0,noAd:0},toolOps:[]});
  expect((await f.row()).assets).toMatchObject({coins:200});expect((await f.row()).rewards?.adEnergy).toEqual({date:'2026-12-10',count:2,claimIds:['ad-prior']});
  expect((await f.post('/v1/assets/coins/apply',{seq:1,opId:'coin-1-reward',kind:'reward',source:'gameplay',delta:20})).json()).toMatchObject({coins:220,walletRevision:2});
 });
 it('uses UTC+8 midnight, recovers before day-two energy and preserves unfinished timer',async()=>{
  const f=await fixture();await f.sign();f.time(Date.parse('2026-12-10T16:01:00Z'));
  const r=await f.sign();expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({sevenSignProgress:2,date:'2026-12-11',energy:7,energyRecoverAt:Date.parse('2026-12-10T16:06:00Z'),rewards:[{type:1,id:2,count:3}]});
 });
 it('grants each configured tool reward and only uses the first-seventh replacement once',async()=>{
  for(const [progress,rewards] of [[2,[{type:2,id:21,count:1}]],[3,[{type:2,id:22,count:1}]],[4,[{type:2,id:22,count:1}]],[5,[{type:1,id:1,count:200}]],[6,[{type:2,id:21,count:1},{type:2,id:22,count:1}]]] as const){
   const f=await fixture(progress);const r=await f.sign();expect(r.statusCode).toBe(200);expect(r.json<{rewards:unknown}>().rewards).toEqual(rewards);expect(r.json<{firstSevenGot:boolean}>().firstSevenGot).toBe(progress===6);
  }
  const f=await fixture(6,{rewards:{sevenSign:{progress:6,lastDate:'2026-12-09',firstSevenGot:true}}});
  expect((await f.sign()).json()).toMatchObject({firstSevenGot:true,sevenSignProgress:7,coins:100,tools:{undo:1,refresh:1}});
  f.time(Date.parse('2026-12-11T16:01:00Z'));expect((await f.get()).json()).toMatchObject({sevenSign:{progress:0,todayState:0,firstSevenGot:true},coins:100});
  expect((await f.sign()).json()).toMatchObject({sevenSignProgress:1,coins:200,firstSevenGot:true});
 });
 it('deduplicates tool batches from one snapshot, clamps each field and retains thirty-two IDs',async()=>{
  const f=await fixture();const apply=(opId:string,delta:object)=>f.post('/v1/assets/tools/apply',{opId,delta});
  expect((await apply('tools-0001',{undo:3,noAd:99})).json()).toEqual({tools:{undo:3,refresh:0,hint:0,noAd:99},toolOps:['tools-0001']});
  await apply('tools-0002',{undo:-1});expect((await apply('tools-0002',{undo:-1})).json()).toMatchObject({tools:{undo:2},toolOps:['tools-0001','tools-0002']});
  for(let i=3;i<38;i++)expect((await apply('tools-'+String(i).padStart(4,'0'),{hint:-99})).statusCode).toBe(200);
  const snapshot=(await f.get()).json<{tools:unknown;toolOps:string[]}>();expect(snapshot.tools).toEqual({undo:2,refresh:0,hint:0,noAd:99});expect(snapshot.toolOps).toHaveLength(32);expect(snapshot.toolOps[0]).toBe('tools-0006');
 });
 it('does not lose simultaneous signin tools, consumption, ordinary coins or energy starts',async()=>{
  const f=await fixture(2,{assets:{coins:100,energy:3,energyMax:10,energyRecoverAt:Date.parse('2026-12-10T16:01:00Z'),tools:{undo:2,refresh:0,hint:0,noAd:0}}});
  const rs=await Promise.all([f.sign(),f.post('/v1/assets/tools/apply',{opId:'tools-use1',delta:{undo:-1}}),f.post('/v1/assets/coins/apply',{seq:1,opId:'coin-1-reward',kind:'reward',source:'gameplay',delta:20}),f.post('/v1/runs/start',{opId:'12345678-1234-4234-8234-123456789abc',levelId:'6'})]);
  expect(rs.map(r=>r.statusCode)).toEqual([200,200,200,200]);expect((await f.row()).assets).toMatchObject({coins:120,energy:2,tools:{undo:2}});expect((await f.row()).recentOps).toHaveLength(1);
 });
 it('caps signin and ordinary coin writes jointly under concurrency',async()=>{
  const f=await fixture(0,{assets:{coins:99999940,energy:10,energyMax:10,energyRecoverAt:0}});
  const rs=await Promise.all([f.sign(),f.post('/v1/assets/coins/apply',{seq:1,opId:'coin-1-earned',kind:'reward',source:'gameplay',delta:40})]);expect(rs.map(r=>r.statusCode)).toEqual([200,200]);
  expect((await f.get()).json()).toMatchObject({coins:99999999,walletRevision:2});
 });
 it('lazily initializes missing reward fields without resetting existing state',async()=>{
  const f=await fixture(0,{rewards:{adEnergy:{date:'2026-12-10',count:5,claimIds:['prior']}}});
  const r=await f.get();expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({coins:100,energy:3,tools:{undo:0,refresh:0,hint:0,noAd:0},toolOps:[],sevenSign:{progress:0,todayState:0,firstSevenGot:false,date:'2026-12-10'}});
  expect((await f.row()).save).toEqual({highestClearedLevel:12});expect((await f.row()).rewards?.adEnergy).toEqual({date:'2026-12-10',count:5,claimIds:['prior']});
 });
 it('rejects spoofed owners, malformed batches and unauthenticated callers',async()=>{
  const f=await fixture();
  for(const payload of [{opId:'short',delta:{undo:1}},{opId:'tools-0001',delta:{}},{opId:'tools-0001',delta:{undo:0}},{opId:'tools-0001',delta:{undo:100}},{opId:'tools-0001',delta:{undo:1.5}},{opId:'tools-0001',delta:{evil:1}},{opId:'tools-0001',delta:{undo:1},playerId:'10000003'}])expect((await f.post('/v1/assets/tools/apply',payload)).statusCode).toBe(400);
  expect((await f.post('/v1/checkin/seven',{day:7})).statusCode).toBe(400);
  expect((await f.app.inject({method:'POST',url:'/v1/checkin/seven',payload:{}})).statusCode).toBe(401);
  expect((await f.post('/v1/checkin/seven',{businessDate:'2026-12-10'},f.app.jwt.sign({playerId:'10000002',platform:'douyin'}))).statusCode).toBe(404);
 });
 it('keeps capped positive and subsequent negative operations ordered in common inventory',async()=>{
  const f=await fixture(2,{assets:{coins:100,energy:10,energyMax:10,energyRecoverAt:0,tools:{undo:9998,refresh:0,hint:0,noAd:0}}});
  expect((await f.sign()).json()).toMatchObject({tools:{undo:9999}});
  expect((await f.post('/v1/assets/tools/apply',{opId:'capped-add',delta:{undo:1}})).json()).toMatchObject({tools:{undo:9999}});
  expect((await f.post('/v1/assets/tools/apply',{opId:'capped-use',delta:{undo:-1}})).json()).toEqual({tools:{undo:9998,refresh:0,hint:0,noAd:0},toolOps:['capped-add','capped-use']});
 });
 it('allows business reward callers to add different sources into the same tool fields without mutating snapshots',()=>{
  const original={undo:2,refresh:9998,hint:0,noAd:1};
  const fromOne=grantTools(original,{undo:1,refresh:3});
  expect(grantTools(fromOne,{undo:2,hint:1})).toEqual({undo:5,refresh:9999,hint:1,noAd:1});
  expect(original).toEqual({undo:2,refresh:9998,hint:0,noAd:1});
 });
 it('deduplicates simultaneous tool requests, including no-op clamped consumption',async()=>{
  const f=await fixture();
  const rs=await Promise.all(Array.from({length:5},()=>f.post('/v1/assets/tools/apply',{opId:'tools-same',delta:{undo:-1}})));
  expect(rs.map(r=>r.statusCode)).toEqual([200,200,200,200,200]);
  for(const r of rs)expect(r.json()).toEqual({tools:{undo:0,refresh:0,hint:0,noAd:0},toolOps:['tools-same']});
 });
 it('reports exhausted writes without granting and confirms a committed operation after three lost write acknowledgements',async()=>{
  const f=await fixture();await f.get();const real=f.players.updateRewardFieldsIfUnchanged.bind(f.players);
  const write=vi.spyOn(f.players,'updateRewardFieldsIfUnchanged').mockResolvedValue(false);
  expect((await f.sign()).statusCode).toBe(500);expect((await f.row()).rewards?.sevenSign).toMatchObject({progress:0});
  expect((await f.post('/v1/assets/tools/apply',{opId:'tools-lost',delta:{undo:1}})).statusCode).toBe(500);
  write.mockImplementation(async(...args)=>{await real(...args);return false;});
  expect((await f.post('/v1/assets/tools/apply',{opId:'tools-lost',delta:{undo:1}})).json()).toMatchObject({tools:{undo:1},toolOps:['tools-lost']});
  expect((await f.sign()).statusCode).toBe(409);expect((await f.row()).rewards?.sevenSign).toMatchObject({progress:1});expect((await f.row()).assets).toMatchObject({coins:200});
 });
 it('CloudBase CAS compares dependent fields, initializes missing fields and never writes parent asset/reward documents',async()=>{
  const writes:{filter:unknown;patch:unknown}[]=[];
  const collection={where(filter:unknown){return{update(patch:unknown){writes.push({filter,patch});return Promise.resolve({updated:1});}};}} as unknown as CloudBaseCollectionReference;
  const store=new CloudBasePlayers(collection,'missing');
  await store.updateRewardFieldsIfUnchanged('p_10000002',{'assets.tools.undo':2,'rewards.toolOps':{opIds:['previous']}},{'assets.tools.undo':1,'rewards.toolOps':{opIds:['previous','tools-next']}});
  expect(writes[0]).toEqual({filter:{_id:'p_10000002','assets.tools.undo':2,'rewards.toolOps':{opIds:['previous']}},patch:{'assets.tools.undo':1,'rewards.toolOps':{opIds:['previous','tools-next']}}});
  await store.updateRewardFieldsIfUnchanged('p_10000002',{'assets.tools.hint':undefined},{'assets.tools.hint':0});
  expect(writes[1]).toEqual({filter:{_id:'p_10000002','assets.tools.hint':'missing'},patch:{'assets.tools.hint':0}});
 });
 it('fills missing coins and individual tool fields while preserving cycle and lifetime history',async()=>{
  const f=await fixture(0,{assets:{coins:100,energy:10,energyMax:10,energyRecoverAt:0,tools:{undo:4}},rewards:{sevenSign:{progress:7,lastDate:'2026-12-09',firstSevenGot:true},adEnergy:{count:5}}});
  expect((await f.get()).json()).toMatchObject({tools:{undo:4,refresh:0,hint:0,noAd:0},sevenSign:{progress:0,firstSevenGot:true},coins:100});
  expect((await f.row()).rewards?.adEnergy).toEqual({count:5});
 });
 it('does not reset malformed reward containers during ordinary coin synchronization',async()=>{
  for(const rewards of [null,[],{sevenSign:null},{sevenSign:[]}] as unknown as Record<string,unknown>[]){
   const f=await fixture(0,{rewards});const before=await f.row();expect((await f.post('/v1/assets/coins/apply',{seq:1,opId:'coin-1-reward',kind:'reward',source:'gameplay',delta:20})).statusCode).toBe(500);expect(await f.row()).toEqual(before);
  }
 });
 it('rejects an invalid preexisting ordinary coin overflow before initializing reward fields',async()=>{
  const f=await fixture(0,{assets:{coins:100000000,energy:10,energyMax:10,energyRecoverAt:0},rewards:undefined});
  const before=await f.row();expect((await f.get()).statusCode).toBe(500);expect((await f.sign()).statusCode).toBe(500);expect((await f.post('/v1/assets/coins/apply',{seq:1,opId:'coin-1-reward',kind:'reward',source:'gameplay',delta:20})).statusCode).toBe(500);expect(await f.row()).toEqual(before);
 });
 it.each(['identity',undefined])('rejects document kind %s before initializing assets or applying rewards',async kind=>{
  for(const withAssets of [false,true]) {
   const f=await fixture(0,{kind,...(!withAssets?{assets:undefined}:{}),rewards:undefined}),before=await f.row();
   expect((await f.sign()).statusCode).toBe(500);
   expect((await f.post('/v1/assets/tools/apply',{opId:'wrong-kind',delta:{undo:1}})).statusCode).toBe(500);
   expect(await f.row()).toEqual(before);
  }
 });
 it('rechecks document kind in the post-initialization snapshot before granting a reward',async()=>{
  const f=await fixture(),read=f.players.getById.bind(f.players);let reads=0;
  vi.spyOn(f.players,'getById').mockImplementation(async id=>{
   const row=await read(id);if(++reads===2 && row)return {...row,kind:'identity'} as unknown as typeof row;return row;
  });
  expect((await f.sign()).statusCode).toBe(500);
  expect((await read('p_10000002'))?.rewards?.sevenSign).toMatchObject({progress:0});
 });
 it.each(['identity',undefined])('GET rejects document kind %s without initializing or recovering assets',async kind=>{
  for(const assets of [undefined,{coins:100,energy:3,energyMax:10,energyRecoverAt:Date.parse('2026-12-10T15:58:00Z')}]) {
   const f=await fixture(0,{kind,assets,rewards:undefined}),before=await f.row();
   expect((await f.get()).statusCode).toBe(500);expect(await f.row()).toEqual(before);
  }
 });
 it('reads an initialized unchanged asset snapshot with one database read',async()=>{
  const f=await fixture();await f.get();const read=f.players.getById.bind(f.players);let reads=0;
  vi.spyOn(f.players,'getById').mockImplementation(id=>{if(++reads>1)return Promise.reject(new Error('unnecessary asset reread'));return read(id);});
  expect((await f.get()).statusCode).toBe(200);
 });
});

it('a day-two refill establishes a new boundary for delayed starts',async()=>{
 const now=Date.parse('2026-12-10T15:59:00Z');
 const f=await fixture(1,{assets:{coins:100,energy:8,energyMax:10,energyRecoverAt:now+120000}});
 expect((await f.sign()).statusCode).toBe(200);
 expect((await f.row()).assets).toMatchObject({energy:10,energyFullAt:now});
 const result=await f.post('/v1/runs/start',{levelId:'8',opId:'00000000-0000-4000-8000-000000000001',runSeq:1,startedAt:now-900000});
 expect(result.json()).toMatchObject({energy:9,energyRecoverAt:now+300000});
});
