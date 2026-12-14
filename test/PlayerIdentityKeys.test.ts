import {afterEach, expect, it, vi} from "vitest";
import type {FastifyInstance} from "fastify";
import {randomUUID} from "node:crypto";
import {MemoryPlayers} from "../src/db/players.js";
import {buildLoginApp} from "../src/loginApp.js";
import {hashPlatformIdentity} from "../src/infrastructure/persistence/IdentityHash.js";
const apps: FastifyInstance[] = [];
afterEach(async () => {vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(a => a.close()));});
async function fixture() {
 const players = new MemoryPlayers();
 const app = await buildLoginApp({jwtSecret:"primary-player-id-test-abcdefghijklmnopqrstuvwxyz", players,
 providers:{wechat:{platform:"wechat", appId:"wx-key-test", resolve:() => Promise.resolve({openId:"owner"})},
 douyin:{platform:"douyin", appId:"tt-key-test", resolve:() => Promise.resolve({openId:"owner"})}}});
 apps.push(app);
 const login = (platform="wechat") => app.inject({method:"POST", url:"/v1/auth/login", payload:{platform,code:"fresh"}});
 return {app, players, login};
}
it("stores a numeric player under p_ and separate i_ mapping, with no hash in JWT", async () => {
 const f=await fixture(), r=await f.login(); expect(r.statusCode).toBe(200);
 const data=r.json<{playerId:string;token:string;isNew:boolean}>(); expect(data.playerId).toBe("10000002");
 expect(await f.players.getById("p_10000002")).toMatchObject({_id:"p_10000002",playerId:"10000002",platform:"wechat",openId:"owner"});
 const key="i_"+hashPlatformIdentity({platform:"wechat",appId:"wx-key-test",openId:"owner"});
 expect(await f.players.getIdentityById(key)).toMatchObject({_id:key,kind:"identity",playerId:"10000002"});
 expect(await f.players.getIdentityById(key)).not.toHaveProperty("assets");
 expect(Object.keys(f.app.jwt.verify(data.token)).sort()).toEqual(["exp","iat","platform","playerId"]);
 expect((await f.login()).json()).toMatchObject({playerId:"10000002",isNew:false});
});
it("assets and starts read only p_ derived from JWT playerId",async()=>{
 const f=await fixture(); await f.login();
 const calls:string[]=[]; const read=f.players.getById.bind(f.players);
 vi.spyOn(f.players,"getById").mockImplementation(id=>{calls.push(id);return read(id);});
 const token=f.app.jwt.sign({playerId:"10000002",platform:"wechat",_id:"p_10000003"});
 const headers={"x-miao-wallet-version":"2",authorization:"Bearer "+token};
 expect((await f.app.inject({url:"/v1/assets",headers})).statusCode).toBe(200);
 expect((await f.app.inject({url:"/v1/runs/start",method:"POST",headers,payload:{opId:randomUUID(),levelId:"6"}})).json()).toMatchObject({energy:9,cost:1});
 expect(calls.length).toBeGreaterThan(0);expect(calls.every(id=>id==="p_10000002")).toBe(true);
});
it("concurrent first logins claim one mapping/player with independent platform IDs",async()=>{
 const f=await fixture(); const create=vi.spyOn(f.players,"create");
 const rs=await Promise.all(Array.from({length:8},()=>f.login()));
 expect(rs.map(r=>r.statusCode)).toEqual(Array(8).fill(200));
 const ids=rs.map(r=>r.json<{playerId:string}>().playerId); expect(new Set(ids).size).toBe(1);
 expect(rs.filter(r=>r.json<{isNew:boolean}>().isNew)).toHaveLength(1);
 expect(await f.players.getById("p_"+ids[0])).toMatchObject({playerId:ids[0]});
 expect(create.mock.calls.every(([row])=>row._id==="p_"+ids[0])).toBe(true);
 expect((await f.login("douyin")).json<{playerId:string}>().playerId).not.toBe(ids[0]);
});
it("reuses a mapping after player creation fails without allocating again",async()=>{
 const f=await fixture(), create=f.players.create.bind(f.players);
 vi.spyOn(f.players,"create").mockRejectedValueOnce(Error("temporary database failure")).mockImplementation(create);
 const alloc=vi.spyOn(f.players,"allocatePlayerId");
 expect((await f.login()).statusCode).toBe(500);
 const retried=await f.login(); expect(retried.statusCode).toBe(200);
 expect(retried.json()).toMatchObject({playerId:"10000002",isNew:true});
 expect(alloc).toHaveBeenCalledTimes(1);
});

it("database reset cutover with a new signing key rejects the previous owner's token for reused playerId",async()=>{
 const f=await fixture();const old=(await f.login()).json<{token:string;playerId:string}>();
 const players=new MemoryPlayers();
 const replacement=await buildLoginApp({jwtSecret:"rotated-primary-id-test-abcdefghijklmnopqrstuvwxyz",players,
 providers:{wechat:{platform:"wechat",appId:"wx-key-test",resolve:()=>Promise.resolve({openId:"new-owner"})}}});
 apps.push(replacement);
 const fresh=(await replacement.inject({method:"POST",url:"/v1/auth/login",payload:{platform:"wechat",code:"fresh"}})).json<{token:string;playerId:string}>();
 expect(fresh.playerId).toBe(old.playerId);
 const headers={"x-miao-wallet-version":"2",authorization:"Bearer "+old.token};
 expect((await replacement.inject({url:"/v1/assets",headers})).statusCode).toBe(401);
 expect((await replacement.inject({url:"/v1/runs/start",method:"POST",headers,payload:{opId:randomUUID(),levelId:"1"}})).statusCode).toBe(401);
 expect((await replacement.inject({url:"/v1/assets",headers:{"x-miao-wallet-version":"2",authorization:"Bearer "+fresh.token}})).statusCode).toBe(200);
});
for(const platform of ["wechat","douyin"]) it("returns the current "+platform+" campaign snapshot without another player read",async()=>{
 const f=await fixture();
 const first=(await f.login(platform)).json<{playerId:string;token:string;progress:unknown}>();
 expect(first.progress).toEqual({highestClearedLevel:0,progressRevision:0,saveUpdatedAt:0});
 const key="p_"+first.playerId;
 const save={highestClearedLevel:18,progressRevision:2,saveUpdatedAt:777};
 expect(await f.players.updateProgressIfUnchanged(key,undefined,save)).toBe(true);
 const reads=vi.spyOn(f.players,"getById");
 const next=(await f.login(platform)).json<{playerId:string;token:string;progress:unknown}>();
 expect(next.progress).toEqual(save);
 expect(reads.mock.calls.filter(([id])=>id===key)).toHaveLength(2); // Login and existing leaderboard projection.
 expect(f.app.jwt.verify(next.token)).not.toHaveProperty("progress");
});
it("does not return a zero snapshot for corrupt stored progress",async()=>{
 const f=await fixture();
 const first=(await f.login()).json<{playerId:string;token:string;progress:unknown}>();
 await f.players.updateProgressIfUnchanged("p_"+first.playerId,undefined,{highestClearedLevel:-1,saveUpdatedAt:1});
 expect((await f.login()).json()).not.toHaveProperty("progress");
});
