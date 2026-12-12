import {afterEach, expect, it, vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {CloudBasePlayers, MemoryPlayers} from '../src/db/players.js';
import type {CloudBaseCollectionReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
import {buildLoginApp} from '../src/loginApp.js';

const id='p_10000002', day='2026-12-11', apps:FastifyInstance[]=[];
afterEach(async()=>{await Promise.all(apps.splice(0).map(a=>a.close()));});
async function fixture(coins=100, extras:object={}) {
  const players=new MemoryPlayers();
  await players.create({_id:id,kind:'player',playerId:'10000002',platform:'wechat',appId:'wx',openId:'test',createdAt:1,lastLoginAt:1,
    assets:{coins,energy:10,energyMax:10,energyRecoverAt:0},wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},...extras});
  const app=await buildLoginApp({players,providers:{},jwtSecret:'test-only',now:()=>Date.parse(day+'T03:00:00Z')}); apps.push(app);
  const auth={authorization:'Bearer '+app.jwt.sign({playerId:'10000002',platform:'wechat'})},headers={...auth,'x-miao-wallet-version':'2'};
  const post=(url:string,payload:object)=>app.inject({method:'POST',url,headers,payload});
  const apply=(seq:number,intent:object)=>post('/v1/assets/coins/apply',{opId:'coin-'+seq+'-abc123',seq,...intent});
  return {players,app,apply,post,auth,headers};
}
it('requires an authenticated version 2 client before changing any state',async()=>{
 const f=await fixture(),before=await f.players.getById(id);
 for(const url of ['/v1/runs/start','/v1/checkin/seven','/v1/assets/tools/apply','/v1/assets/energy/ad','/v1/assets/coins/apply','/v1/assets/coins']) {
  expect((await f.app.inject({method:'POST',url,headers:f.auth,payload:{balance:900}})).statusCode).toBe(426);
 }
 expect((await f.app.inject({url:'/v1/assets',headers:f.auth})).statusCode).toBe(426);
 expect((await f.post('/v1/assets/coins',{balance:1000})).statusCode).toBe(426);
 expect((await f.app.inject({url:'/v1/assets'})).statusCode).toBe(401);
 expect(await f.players.getById(id)).toEqual(before);
});
it('settles a concurrent duplicate once, rejects stale, changed and skipped intentions',async()=>{
 const f=await fixture(), intent={kind:'reward',source:'gameplay',delta:20};
 const both=await Promise.all([f.apply(1,intent),f.apply(1,intent)]);
 for(const r of both)expect(r.json()).toMatchObject({coinProtocol:2,coins:120,clientSeq:1,walletRevision:1,lastClientReceipt:{before:100,after:120,actualDelta:20}});
 expect((await f.apply(1,{...intent,source:'gm'})).statusCode).toBe(409);
 expect((await f.apply(3,intent)).statusCode).toBe(409);
 expect((await f.apply(2,{kind:'spend',source:'spend',delta:-15})).json()).toMatchObject({coins:105,clientSeq:2});
 expect((await f.apply(1,intent)).json()).toMatchObject({clientSeq:2,coins:105});
});
it('settles a clipped reward at zero, then accepts a fresh reward after a debit',async()=>{
 const f=await fixture(99999999),earn={kind:'reward',source:'ad',delta:100};
 expect((await f.apply(1,earn)).json<{lastClientReceipt:unknown}>().lastClientReceipt).toMatchObject({actualDelta:0,outcome:'applied'});
 await f.apply(2,{kind:'spend',source:'gm',delta:-30});
 expect((await f.apply(3,earn)).json<{lastClientReceipt:unknown}>().lastClientReceipt).toMatchObject({before:99999969,actualDelta:30,after:99999999});
});
it.each([[6,100,1001],[7,300,1002],[8,500,1003],[9,1000,1004]])('sells SKU %i atomically and enforces its daily limit',async(goodsId,price,packId)=>{
 const f=await fixture(2000),intent={kind:'purchase',goodsId,expectedPrice:price,businessDate:day};
 const sale=await f.apply(1,intent);
 expect(sale.json()).toMatchObject({coins:2000-price,shopPurchases:{date:day,counts:{[goodsId]:1}},lastClientReceipt:{outcome:'applied',purchase:{packId,count:1,price,goodsId,businessDate:day}}});
 expect((await f.apply(1,intent)).json()).toEqual(sale.json());
 expect((await f.apply(2,intent)).json<{lastClientReceipt:unknown}>().lastClientReceipt).toMatchObject({outcome:'rejected',actualDelta:0});
});
it('persists a refusal even after sign-in funds arrive and refuses stale claims',async()=>{
 const f=await fixture(0),intent={kind:'purchase',goodsId:6,expectedPrice:100,businessDate:day};
 const rejected=(await f.apply(1,intent)).json<{lastClientReceipt:unknown}>().lastClientReceipt;
 expect(rejected).toMatchObject({outcome:'rejected',actualDelta:0});
 expect((await f.post('/v1/checkin/seven',{businessDate:day})).json()).toMatchObject({coins:100,walletRevision:2,clientSeq:1,lastClientReceipt:rejected});
 expect((await f.apply(1,intent)).json()).toMatchObject({coins:100,lastClientReceipt:rejected});
 expect((await f.post('/v1/checkin/seven',{businessDate:'2026-12-10'})).json()).toMatchObject({code:'BUSINESS_DATE_CHANGED',coins:100});
 expect((await f.apply(2,{...intent,expectedPrice:1})).json<{lastClientReceipt:unknown}>().lastClientReceipt).toMatchObject({outcome:'rejected',actualDelta:0});
 expect((await f.apply(3,{...intent,businessDate:'2026-12-10'})).json<{lastClientReceipt:unknown}>().lastClientReceipt).toMatchObject({outcome:'rejected',actualDelta:0});
});
it('retries a lost CAS and fails closed when contention persists',async()=>{
 const f=await fixture(),write=vi.spyOn(f.players,'updateRewardFieldsIfUnchanged');
 write.mockResolvedValueOnce(false);
 expect((await f.apply(1,{kind:'reward',source:'gameplay',delta:10})).json<{coins:number}>().coins).toBe(110);
 write.mockResolvedValue(false);
 expect((await f.apply(2,{kind:'reward',source:'ad',delta:5})).statusCode).toBe(500);
 expect((await f.players.getById(id))?.assets).toMatchObject({coins:110});
});
it('rejects resolved SDK errors even if an updated count is present',async()=>{
 const collection={where:()=>({update:()=>Promise.resolve({updated:1,code:'DATABASE_ERROR'})})} as unknown as CloudBaseCollectionReference;
 await expect(new CloudBasePlayers(collection).updateRewardFieldsIfUnchanged(id,{},{})).rejects.toThrow();
});
it('imports only the unconfirmed part using the frozen watermark once',async()=>{
 const f=await fixture(350,{wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null,legacyImport:{handledTarget:150}}});
 const legacy={kind:'legacy',opId:'coin-1-legacy-v1',legacy:{base:100,unsynced:70}};
 expect((await f.apply(1,legacy)).json()).toMatchObject({coins:370,lastClientReceipt:{actualDelta:20}});
 expect((await f.apply(1,legacy)).json()).toMatchObject({coins:370});
 expect((await f.players.getById(id))?.wallet).toMatchObject({legacyImport:{imported:true}});
});


it.each([
 [150,100,50,350],[150,100,70,370],[150,null,15,365]
])('imports only the remainder for watermark %i, base %s and pending %i',async(handledTarget,base,unsynced,expected)=>{
 const f=await fixture(350,{wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null,legacyImport:{handledTarget}}});
 const input={kind:'legacy',opId:'coin-1-legacy-v1',legacy:{base,unsynced}};
 expect((await f.apply(1,input)).json()).toMatchObject({clientSeq:1,coins:expected});
});
it.each([{handledTarget:90},{handledTarget:100,capUncertain:true}])('preserves the evidence when legacy attribution is ambiguous',async legacyImport=>{
 const f=await fixture(350,{wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null,legacyImport}});
 const before=await f.players.getById(id);
 const r=await f.apply(1,{kind:'legacy',opId:'coin-1-legacy-v1',legacy:{base:100,unsynced:20}});
 expect(r.statusCode).toBe(409);
 expect(r.json()).toMatchObject({coins:350,clientSeq:0,code:'WALLET_LEGACY_REVIEW_REQUIRED'});
 expect(await f.players.getById(id)).toEqual(before);
});
it('rejects malformed intentions, unknown owners and foreign platforms before modifying the wallet',async()=>{
 const f=await fixture(),before=await f.players.getById(id);
 const valid={seq:1,opId:'coin-1-abc',kind:'reward',delta:1,source:'gm'};
 for(const payload of [{...valid,seq:2},{...valid,opId:'coin-1-'},{...valid,delta:1.5},{...valid,source:'spend'},
   {...valid,delta:Number.MAX_SAFE_INTEGER+1},{...valid,extra:3},{...valid,kind:'spend'}, {seq:1,opId:'coin-1-shop',kind:'purchase',goodsId:10,expectedPrice:0,businessDate:day}]){
  expect((await f.post('/v1/assets/coins/apply',payload)).statusCode).toBe(400);
 }
 for(const owner of [{playerId:'10000003',platform:'wechat'},{playerId:'10000002',platform:'douyin'}]){
  const authorization='Bearer '+f.app.jwt.sign(owner);
  expect((await f.app.inject({method:'POST',url:'/v1/assets/coins/apply',payload:valid,headers:{...f.headers,authorization}})).statusCode).toBe(404);
 }
 expect(await f.players.getById(id)).toEqual(before);
});

it('refuses all v2 operations on an unmigrated document without initializing fields or debiting energy',async()=>{
 const f=await fixture(100,{wallet:undefined}),before=await f.players.getById(id);
 const reads=await f.app.inject({url:'/v1/assets',headers:f.headers});expect(reads.statusCode).toBe(500);
 for(const [url,payload] of [
  ['/v1/assets/energy/ad',{claimId:'claim-migrate'}],
  ['/v1/runs/start',{opId:'12345678-1234-4234-8234-123456789abc',levelId:'5'}],
  ['/v1/assets/tools/apply',{opId:'tools-migrate',delta:{undo:1}}],
  ['/v1/checkin/seven',{businessDate:day}],
 ] as const)expect((await f.post(url,payload)).statusCode).toBe(500);
 expect(await f.players.getById(id)).toEqual(before);
});
it('preserves missing assets on legacy documents and corrupt nonempty wallets until reviewed',async()=>{
 for(const wallet of [undefined,{version:2,revision:1,clientSeq:0,lastClientReceipt:null}]){
  const f=await fixture(0,{assets:undefined,wallet}),before=await f.players.getById(id);
  expect((await f.app.inject({url:'/v1/assets',headers:f.headers})).statusCode).toBe(500);
  expect(await f.players.getById(id)).toEqual(before);
 }
});
