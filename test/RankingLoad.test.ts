import {expect,it,vi} from "vitest";
import {buildLoginApp} from "../src/loginApp.js";
import {MemoryPlayers} from "../src/db/players.js";
import {InMemoryLevelLeaderboardRepository} from "../src/infrastructure/repositories/InMemoryLevelLeaderboardRepository.js";
import {setTimeout as delay} from "node:timers/promises";
const turn=()=>new Promise<void>(r=>setImmediate(r));
async function setup(slowFirst = false){
 const players=new MemoryPlayers(), leaderboard=new InMemoryLevelLeaderboardRepository({rebuild:true});
 const app=await buildLoginApp({players,leaderboard,jwtSecret:"local-fixture-for-latency-measurements-only",providers:{wechat:{platform:"wechat",appId:"test",resolve:()=>Promise.resolve({openId:"fixture"})}}});
 const login=()=>app.inject({method:"POST",url:"/v1/auth/login",payload:{platform:"wechat",code:"fixture"}});
 let firstReads = 0;
 if (slowFirst) {
  const find = leaderboard.findByPlayerId.bind(leaderboard);
  vi.spyOn(leaderboard, "findByPlayerId").mockImplementation(async id => { firstReads++; await delay(450); return find(id); });
 }
 const start = performance.now();
 const first=(await login()).json<{token:string;playerId:string}>();
 const sync=(n:number,rev=0,reset=false)=>app.inject({method:"POST",url:"/v1/saves/sync",headers:{authorization:"Bearer "+first.token},payload:{highestClearedLevel:n,progressRevision:rev,...(reset?{resetTutorial:true}:{})}});
 const firstMs = Math.round(performance.now() - start);
 await turn();return {firstMs,firstReads,app,players,leaderboard,login,sync,id:first.playerId}
}
it('login and progress do not wait on a slow ranking store',async()=>{
 const f=await setup();try{
  const find=f.leaderboard.findByPlayerId.bind(f.leaderboard);
  const spy=vi.spyOn(f.leaderboard,'findByPlayerId').mockImplementation(async id=>{await delay(450);return find(id)});
  const measure=async(fn:()=>PromiseLike<{statusCode:number}>)=>{const t=performance.now();const res=await fn();expect(res.statusCode).toBe(200);return Math.round(performance.now()-t)};
  const progress=await measure(()=>f.sync(18));await delay(480);
  const login=await measure(()=>f.login());await delay(480);
  console.log('450ms ranking lookup; progress ms',progress,'same login ms',login,'ranking reads',spy.mock.calls.length);
  expect((await find(f.id))?.level).toBe(19);
  expect(Math.max(login,progress)).toBeLessThan(200);
 }finally{await f.app.close()}
});
it('unchanged progress avoids repeated lookups, login and progress share the confirmed result',async()=>{
 const f=await setup();try{
  await f.sync(18);await turn();
  const rank=vi.spyOn(f.leaderboard,'findByPlayerId'),player=vi.spyOn(f.players,'getById');
  for(let i=0;i<10;i++){await f.sync(18);await f.login();await turn()}
  console.log('10 sync + 10 login: player reads',player.mock.calls.length,'ranking reads',rank.mock.calls.length);
  expect(player.mock.calls.length).toBe(20);expect(rank.mock.calls.length).toBe(0);
 }finally{await f.app.close()}
});
it('a failed write is repaired on a same-progress retry',async()=>{
 const f=await setup();try{
  vi.spyOn(f.leaderboard,'upsertScore').mockRejectedValueOnce(new Error('offline'));
  await f.sync(18);await turn();expect((await f.leaderboard.findByPlayerId(f.id))?.level).toBe(1);
  await f.sync(18);await turn();expect((await f.leaderboard.findByPlayerId(f.id))?.level).toBe(19);
 }finally{await f.app.close()}
});
it('a reset wins against a late old score, including concurrent duplicates',async()=>{
 const f=await setup();try{
  let open!:()=>void;const gate=new Promise<void>(r=>open=r);
  const original=f.leaderboard.upsertScore.bind(f.leaderboard);
  const write=vi.spyOn(f.leaderboard,'upsertScore').mockImplementation(async v=>{if(v.level===19)await gate;return original(v)});
  await f.sync(18);await Promise.all([f.sync(18),f.sync(18),f.login()]);
  await f.sync(0,0,true);await turn();open();await turn();
  expect(await f.leaderboard.findByPlayerId(f.id)).toMatchObject({level:1,progressRevision:1});
  expect(write.mock.calls.filter(([x])=>x.level===19)).toHaveLength(1)
 }finally{await f.app.close()}
});

it("first login completes while the first ranking read is still pending", async () => {
 const f = await setup(true);
 try {
  console.log("450ms ranking lookup, first login ms", f.firstMs);
  expect(f.firstReads).toBe(1);
  await delay(480);
  vi.restoreAllMocks();
  expect((await f.leaderboard.findByPlayerId(f.id))?.level).toBe(1);
  expect(f.firstMs).toBeLessThan(200);
 } finally { await f.app.close(); }
});
