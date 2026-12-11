/* eslint-disable @typescript-eslint/require-await -- Test doubles intentionally implement async I/O contracts without real I/O. */
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {buildLoginApp} from '../src/loginApp.js';
import {MemoryPlayers} from '../src/db/players.js';
import {MemoryProfiles} from '../src/db/profiles.js';
import {InMemoryLevelLeaderboardRepository} from '../src/infrastructure/repositories/InMemoryLevelLeaderboardRepository.js';
import {CloudBaseLevelLeaderboardRepository} from '../src/infrastructure/repositories/CloudBaseLevelLeaderboardRepository.js';
import type {CloudBaseCollectionReference,CloudBaseDatabase,CloudBaseQueryReference} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
type Data={playerId:string;openId:string;nickName:string;entries:{rank:number;level:number;nickName:string}[];self:{rank:number;level:number;reachedAt:number}};
const apps:FastifyInstance[]=[];
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(apps.splice(0).map(a=>a.close()));});
async function fixture(){
 const players=new MemoryPlayers(),profiles=new MemoryProfiles(),leaderboard=new InMemoryLevelLeaderboardRepository({rebuild:true});let time=1000;
 for(const [playerId,platform] of [['10000002','wechat'],['10000003','wechat'],['10000004','douyin']] as const) {
  await players.allocatePlayerId(); await players.create({_id:'p_'+playerId,kind:'player',playerId,platform,appId:'app',openId:'private-'+playerId,createdAt:100,lastLoginAt:100,assets:{coins:25,energy:3,energyMax:10,energyRecoverAt:999999},rewards:{adEnergy:{date:'x',count:1,claimIds:['prior']}}}); }
 const app=await buildLoginApp({jwtSecret:'card8-test-only-abcdefghijklmnopqrstuvwxyz12345678',players,profiles,leaderboard,providers:{wechat:{platform:'wechat',appId:'wx',resolve:async()=>({openId:'own-openid'})},douyin:{platform:'douyin',appId:'tt',resolve:async()=>({openId:'tt-private'})}},now:()=>time});apps.push(app);
 const request=(method:'GET'|'PUT'|'POST',url:string,body?:object,id='10000002',platform='wechat')=>app.inject({method,url,headers:{authorization:'Bearer '+app.jwt.sign({playerId:id,platform})},...(body?{payload:body}:{})});
 return{players,profiles,leaderboard,app,request,time:(v:number)=>time=v};
}
describe('rebuild profile and platform leaderboard',()=>{
 it('returns own wechat openId in login while keeping douyin identity private and stable',async()=>{
  const f=await fixture();const a=(await f.app.inject({method:'POST',url:'/v1/auth/login',payload:{platform:'wechat',code:'a'}})).json<Data>();
  expect(a.openId).toBe('own-openid');const b=(await f.app.inject({method:'POST',url:'/v1/auth/login',payload:{platform:'wechat',code:'b'}})).json<Data>();expect(b.playerId).toBe(a.playerId);
  const tt=(await f.app.inject({method:'POST',url:'/v1/auth/login',payload:{platform:'douyin',code:'c'}})).json<Data>();expect(tt).not.toHaveProperty('openId');
 });
 it('validates profile input and saves only own profile without initializing or changing gameplay',async()=>{
  const f=await fixture(),before=structuredClone(await f.players.getById('p_10000002'));
  expect((await f.request('GET','/v1/profile')).json<Data>()).toEqual({exists:false,nickName:'',avatarUrl:'',updatedAt:0});
  for(const body of [{},{nickName:' ',avatarUrl:''},{nickName:'ok',avatarUrl:'http://bad'},{nickName:'a\nb',avatarUrl:''}])expect((await f.request('PUT','/v1/profile',body)).statusCode).toBe(400);
  const saved=await f.request('PUT','/v1/profile',{nickName:'  cat  ',avatarUrl:'https://example.com/a.png',playerId:'10000003'});
  expect(saved.statusCode).toBe(200);expect(saved.json<Data>()).toEqual({exists:true,nickName:'cat',avatarUrl:'https://example.com/a.png',updatedAt:1000});
  expect((await f.request('GET','/v1/profile')).json<Data>()).toEqual(saved.json<Data>());expect(await f.profiles.get('10000003')).toBeUndefined();expect(await f.players.getById('p_10000002')).toEqual(before);
 });
 it('requires the JWT and checks its player platform against the actual player record',async()=>{
  const f=await fixture();for(const url of ['/v1/profile','/v1/leaderboard/level']){
   expect((await f.app.inject({method:'GET',url})).statusCode).toBe(401);
   expect((await f.request('GET',url,undefined,'10000002','douyin')).statusCode).toBe(404);
   expect((await f.request('GET',url,undefined,'10000999')).statusCode).toBe(404);
  }
 });
 it('projects confirmed progress, caps entry at 150 and keeps original confirmation time on repair',async()=>{
  const f=await fixture();await f.request('POST','/v1/saves/sync',{highestClearedLevel:12});
  expect((await f.request('GET','/v1/leaderboard/level')).json<Data>()).toMatchObject({entries:[{rank:1,level:13,reachedAt:1000,isSelf:true}],self:{rank:1,level:13,reachedAt:1000}});
  f.time(10000);await f.request('POST','/v1/saves/sync',{highestClearedLevel:12});expect((await f.leaderboard.findByPlayerId('10000002'))?.reachedAt).toBe(1000);
  await f.request('POST','/v1/saves/sync',{highestClearedLevel:150});expect((await f.request('GET','/v1/leaderboard/level')).json<Data>().self.level).toBe(150);
 });
 it('never exposes other IDs or platforms and computes self rank within its platform outside page one',async()=>{
  const f=await fixture();for(let i=0;i<25;i++)await f.leaderboard.upsertScore({playerId:String(10000100+i),platform:'wechat',level:100-i,nickName:'cat',avatarUrl:'',updatedAt:100+i});
  await f.leaderboard.upsertScore({playerId:'10000004',platform:'douyin',level:150,nickName:'tt-only',avatarUrl:'',updatedAt:1});
  const r=await f.request('GET','/v1/leaderboard/level?offset=0&limit=20&platform=douyin');expect(r.statusCode).toBe(200);const page=r.json<Data>();expect(page.entries).toHaveLength(20);expect(page.entries[0]!.rank).toBe(1);expect(page.self.rank).toBe(26);expect(JSON.stringify(page)).not.toContain('playerId');expect(JSON.stringify(page)).not.toContain('tt-only');
  const tail=(await f.request('GET','/v1/leaderboard/level?offset=20&limit=20')).json<Data>();expect(tail.entries.map((x:{rank:number})=>x.rank)).toEqual([21,22,23,24,25,26]);
  expect((await f.request('GET','/v1/leaderboard/level',undefined,'10000004','douyin')).json<Data>().self.rank).toBe(1);
 });
 it('repairs a failed projection on opening the leaderboard without another cleared level',async()=>{
  const f=await fixture(),write=vi.spyOn(f.leaderboard,'upsertScore').mockRejectedValueOnce(new Error('db'));
  expect((await f.request('POST','/v1/saves/sync',{highestClearedLevel:20})).statusCode).toBe(200);expect(await f.leaderboard.findByPlayerId('10000002')).toBeUndefined();
  f.time(50000);expect((await f.request('GET','/v1/leaderboard/level')).json<Data>().self).toEqual({rank:1,level:21,reachedAt:1000});expect(write).toHaveBeenCalledTimes(2);
 });
 it('updates profile once, allows stale leaderboard names and never repairs names when opening',async()=>{
  const f=await fixture();await f.request('GET','/v1/leaderboard/level');await f.request('PUT','/v1/profile',{nickName:'old',avatarUrl:''});
  const update=vi.spyOn(f.leaderboard,'updateProfile').mockRejectedValueOnce(new Error('db'));
  expect((await f.request('PUT','/v1/profile',{nickName:'new',avatarUrl:''})).statusCode).toBe(200);
  expect((await f.request('GET','/v1/leaderboard/level')).json<Data>().entries[0]!.nickName).toBe('old');expect(update).toHaveBeenCalledTimes(1);expect((await f.request('GET','/v1/profile')).json<Data>().nickName).toBe('new');
 });
 it('limits extra progress wait to 300ms while a late projection may still finish',async()=>{
  const f=await fixture();let release!:()=>void;const original=f.leaderboard.upsertScore.bind(f.leaderboard);
  vi.spyOn(f.leaderboard,'upsertScore').mockImplementation(async c=>{await new Promise<void>(r=>release=r);return original(c);});
  const start=Date.now(),r=await f.request('POST','/v1/saves/sync',{highestClearedLevel:8});expect(r.statusCode).toBe(200);expect(Date.now()-start).toBeLessThan(1000);expect(await f.leaderboard.findByPlayerId('10000002')).toBeUndefined();release();await new Promise(r=>setTimeout(r,0));expect((await f.leaderboard.findByPlayerId('10000002'))?.level).toBe(9);
 });
 it('rejects malformed pagination and caps the limit',async()=>{
  const f=await fixture();for(const q of ['offset=-1','offset=1.5','limit=0','limit=x'])expect((await f.request('GET','/v1/leaderboard/level?'+q)).statusCode).toBe(400);
  expect((await f.request('GET','/v1/leaderboard/level?limit=100')).statusCode).toBe(200);
 });
});

function cloudFixture(){
 const rows=new Map<string,Record<string,unknown>>();let creates=0,updates=0;
 const match=(row:Record<string,unknown>,filter:object)=>Object.entries(filter as Record<string,unknown>).every(([k,v])=>v&&typeof v==='object'&&'lt' in v?String(row[k])<String(v.lt):row[k]===v);
 const collection={
  doc:(id:string)=>({get:async()=>({data:rows.has(id)?[structuredClone(rows.get(id))]:[],requestId:'get'}),set:async()=>{throw new Error('Overwrite is forbidden');},remove:async()=>({requestId:'remove'})}),
  add:async(data:Record<string,unknown>)=>{creates++;const id=String(data._id);if(rows.has(id))throw Object.assign(new Error('duplicate'),{code:'DATABASE_DUPLICATE_WRITE'});rows.set(id,structuredClone(data));return{requestId:'add'};},
  where:(filter:object)=>{let offset=0,limit=Infinity;const candidates=()=>[...rows.values()].filter(r=>match(r,filter)).sort((a,b)=>String(a.sortKey).localeCompare(String(b.sortKey)));const q:CloudBaseQueryReference={get:async()=>({data:candidates().slice(offset,offset+limit),requestId:'query'}),count:async()=>({total:candidates().length,requestId:'count'}),update:async patch=>{updates++;const found=candidates();for(const r of found)Object.assign(r,patch);return{updated:found.length,requestId:'update'};},orderBy:()=>q,skip:n=>{offset=n;return q;},limit:n=>{limit=n;return q;}};return q;}
 } as unknown as CloudBaseCollectionReference;
 const database={command:{lt:(value:unknown)=>({lt:value})},RegExp:()=>/./} as unknown as Pick<CloudBaseDatabase,'command'|'RegExp'>;
 return{rows,collection,repo:new CloudBaseLevelLeaderboardRepository(collection,database,{rebuild:true}),stats:()=>({creates,updates})};
}
describe('CloudBase rebuild writes',()=>{
 it('handles concurrent initial and subsequent projections without overwrites, downgrades or name loss',async()=>{
  const f=cloudFixture(),score=(level:number)=>({playerId:'10000002',platform:'wechat' as const,level,nickName:'old',avatarUrl:'',updatedAt:1000});
  await Promise.all([f.repo.upsertScore(score(10)),f.repo.upsertScore(score(20))]);expect((await f.repo.findByPlayerId('10000002'))?.level).toBe(20);
  await f.repo.updateProfile('10000002',{nickName:'new',avatarUrl:'',updatedAt:2000});await Promise.all([f.repo.upsertScore(score(30)),f.repo.upsertScore(score(25))]);
  const row=await f.repo.findByPlayerId('10000002');expect(row).toMatchObject({level:30,nickName:'new',reachedAt:1000});await f.repo.upsertScore({...score(30),updatedAt:9000});expect((await f.repo.findByPlayerId('10000002'))?.reachedAt).toBe(1000);expect(f.stats().creates).toBe(2);
 });
 it('counts only the requested platform for list and own rank with douyin entries supported',async()=>{
  const f=cloudFixture();for(const [id,platform,level] of [['10000002','wechat',10],['10000003','wechat',20],['10000004','douyin',150]] as const)await f.repo.upsertScore({playerId:id,platform,level,nickName:'cat',avatarUrl:'',updatedAt:100});
  expect((await f.repo.list({offset:0,limit:20,platform:'wechat'})).map(r=>r.rank)).toEqual([1,2]);expect((await f.repo.list({offset:0,limit:1,platform:'wechat',playerId:'10000002'}))[0]?.rank).toBe(2);
  expect((await f.repo.list({offset:0,limit:20,platform:'douyin'}))[0]?.rank).toBe(1);
 });
});
