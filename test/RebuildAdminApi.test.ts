/* eslint-disable @typescript-eslint/require-await */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildLoginApp } from "../src/loginApp.js";
import { MemoryPlayers, type PlayerDoc } from "../src/db/players.js";
import { InMemoryLevelLeaderboardRepository } from "../src/infrastructure/repositories/InMemoryLevelLeaderboardRepository.js";
import { MemoryProfiles } from "../src/db/profiles.js";
import { AdminAuthService } from "../src/domain/admin/AdminAuthService.js";
import { InMemoryAdminAuditRepository, InMemoryAdminSessionRepository, InMemoryAdminUserRepository } from "../src/infrastructure/repositories/InMemoryAdminRepositories.js";
import { CloudBaseRebuildAdminPlayers, type AdminPlayerReader } from "../src/admin/RebuildAdminPlayers.js";
import { loadRebuildAdminConfig } from "../src/admin/RebuildAdminConfig.js";

const origin = "https://admin-test.sujiegame.com";
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(a => a.close())); });
async function fixture() {
  let clock = 301000;
  const players = new MemoryPlayers(), profiles = new MemoryProfiles();
  const leaderboard = new InMemoryLevelLeaderboardRepository({rebuild:true});
  for (const [playerId,platform] of [["10000002","wechat"],["10000003","douyin"]] as const) await leaderboard.upsertScore({playerId,platform,level:16,nickName:"同名",avatarUrl:"",updatedAt:100});
  const row: PlayerDoc = {wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},_id:"p_10000002",kind:"player",playerId:"10000002",platform:"wechat",appId:"wx-test",openId:"never-return-this",createdAt:1,lastLoginAt:2,
    assets:{coins:300,energy:8,energyMax:10,energyRecoverAt:1000,tools:{undo:2,refresh:3,hint:0,noAd:1}},save:{highestClearedLevel:15,saveUpdatedAt:2}};
  await players.create(row);
  const reader: AdminPlayerReader = {
    get: id => players.getById("p_"+id),
    list: async q => (!q.platform || q.platform==="wechat") && (!q.before || "10000002"<q.before) ? [row] : [],
  };
  const audits = new InMemoryAdminAuditRepository();
  const auth = new AdminAuthService({users:new InMemoryAdminUserRepository(),sessions:new InMemoryAdminSessionRepository(),audits,now:()=>clock});
  await auth.ensureBootstrapAdmin("test.admin","correct-test-password","测试管理员");
  const app = await buildLoginApp({players,profiles,jwtSecret:"test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz",now:()=>clock,leaderboard,
    providers:{wechat:{platform:"wechat",appId:"wx-test",resolve:async()=>({openId:"x"})},douyin:{platform:"douyin",appId:"tt-test",resolve:async()=>({openId:"y"})}},
    admin:{auth,audits,reader,environment:"test",webOrigin:origin,secureCookie:true}});
  apps.push(app);
  const login = () => app.inject({method:"POST",url:"/admin/v1/auth/login",headers:{origin},payload:{account:"test.admin",password:"correct-test-password"}});
  return {app,players,row,login,setNow:(value:number)=>{clock=value;}};
}
function cookie(value: string | string[] | undefined) { return (Array.isArray(value)?value[0]:value)!.split(";")[0]!; }
describe("重构测试管理接口",()=>{
  it("环境探测无需登录，不暴露密钥，未授权玩家访问返回401",async()=>{
    const {app}=await fixture();
    const meta=await app.inject("/admin/v1/environment");
    expect(meta.statusCode).toBe(200);expect(meta.headers["x-miao-environment"]).toBe("test");
    expect(meta.headers["cache-control"]).toBe("no-store");expect(meta.json<{data:unknown}>().data).toMatchObject({environment:"test",dataModel:"rebuild-v1"});
    expect(meta.body).not.toMatch(/secret|openId|apiKey/i);
    expect((await app.inject("/admin/v1/players")).statusCode).toBe(401);
  });
  it("登录用安全Cookie、仅发布已实现权限，登出撤销会话",async()=>{
    const {app,login}=await fixture(),res=await login();
    expect(res.statusCode).toBe(200);expect(res.headers["set-cookie"]).toContain("miao_admin_test_session=");
    expect(res.headers["set-cookie"]).toContain("Secure");expect(res.headers["set-cookie"]).toContain("HttpOnly");expect(res.headers["set-cookie"]).toContain("SameSite=Strict");
    expect(res.json<{data:{identity:{permissions:string[]}}}>().data.identity.permissions).toEqual(["player:read","assets:adjust"]);
    const session=cookie(res.headers["set-cookie"]);
    expect((await app.inject({url:"/admin/v1/auth/me",headers:{cookie:session}})).statusCode).toBe(200);
    expect((await app.inject({method:"POST",url:"/admin/v1/auth/logout",headers:{origin,cookie:session}})).statusCode).toBe(200);
    expect((await app.inject({url:"/admin/v1/auth/me",headers:{cookie:session}})).statusCode).toBe(401);
    expect((await app.inject({url:"/admin/v1/auth/me",headers:{cookie:session.replace("_test_","_")}})).statusCode).toBe(401);
  });
  it("回显钱包金币、自然恢复体力和关卡，不写玩家，不泄漏身份",async()=>{
    const {app,players,login}=await fixture(),before=await players.getById("p_10000002");
    const session=cookie((await login()).headers["set-cookie"]);
    const res=await app.inject({url:"/admin/v1/players/10000002",headers:{cookie:session}});
    expect(res.statusCode).toBe(200);
    expect(res.json<{data:unknown}>().data).toMatchObject({id:"10000002",assets:{coins:300,walletRevision:0,energy:10,energyRecoverAt:0},progress:{highestClearedLevel:15,currentLevel:16}});
    expect(res.body).not.toMatch(/openId|never-return|recentOps|tokenHash/);
    expect(await players.getById("p_10000002")).toEqual(before);
    expect((await app.inject({url:"/admin/v1/players?platform=douyin",headers:{cookie:session}})).json<{data:{items:unknown[]}}>().data.items).toEqual([]);
    expect((await app.inject({url:"/admin/v1/players/10000002?platform=douyin",headers:{cookie:session}})).statusCode).toBe(404);
  });
  it("拒绝未知来源、缺失来源的写入及非法参数",async()=>{
    const {app,login}=await fixture();
    for(const headers of [{},{origin:"https://evil.example"}])expect((await app.inject({method:"POST",url:"/admin/v1/auth/login",headers,payload:{account:"test.admin",password:"correct-test-password"}})).statusCode).toBe(403);
    const session=cookie((await login()).headers["set-cookie"]);
    for(const url of ["/admin/v1/players?limit=51","/admin/v1/players?cursor=not-an-id","/admin/v1/players?platform=bytedance","/admin/v1/players/invalid"])
      expect((await app.inject({url,headers:{cookie:session}})).statusCode).toBe(400);
  });
  it("限制重复登录，时间窗口结束可恢复",async()=>{
    const {app,setNow}=await fixture();
    for(let i=0;i<10;i++)expect((await app.inject({method:"POST",url:"/admin/v1/auth/login",headers:{origin},payload:{account:"missing",password:"wrong"}})).statusCode).toBe(401);
    expect((await app.inject({method:"POST",url:"/admin/v1/auth/login",headers:{origin},payload:{account:"missing",password:"wrong"}})).statusCode).toBe(429);
    setNow(901001);
    expect((await app.inject({method:"POST",url:"/admin/v1/auth/login",headers:{origin},payload:{account:"missing",password:"wrong"}})).statusCode).toBe(401);
  });
  it("仓储精确查p_，列表带kind且排除映射，并使用稳定游标",async()=>{
    const get=vi.fn().mockResolvedValue({data:[{_id:"i_wrong",kind:"identity",playerId:"10000002"}]}),doc=vi.fn(()=>({get}));
    const query={orderBy:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),get:vi.fn().mockResolvedValue({data:[]})},where=vi.fn(()=>query),lt=vi.fn((x:unknown)=>({lt:x}));
    const reader=new CloudBaseRebuildAdminPlayers({doc,where} as never,{lt});
    expect(await reader.get("10000002")).toBeUndefined();expect(doc).toHaveBeenCalledWith("p_10000002");
    await reader.list({before:"10000005",platform:"wechat",limit:21});
    expect(where).toHaveBeenCalledWith({kind:"player",platform:"wechat",playerId:{lt:"10000005"}});
    expect(query.orderBy).toHaveBeenCalledWith("playerId","desc");
  });
  it("两平台榜独立排名，缺少平台直接拒绝",async()=>{
    const {app,login}=await fixture(),session=cookie((await login()).headers["set-cookie"]);
    for (const [platform,id] of [["wechat","10000002"],["douyin","10000003"]]) {
      const res=await app.inject({url:"/admin/v1/leaderboards/level?platform="+platform,headers:{cookie:session}});
      expect(res.statusCode).toBe(200);
      expect(res.json<{data:{items:unknown[]}}>().data.items).toEqual([expect.objectContaining({rank:1,playerId:id,platform})]);
    }
    expect((await app.inject({url:"/admin/v1/leaderboards/level",headers:{cookie:session}})).statusCode).toBe(400);
  });
  it("引导写入前拒绝占位凭据或域名环境搭配错误",()=>{
    const valid={ADMIN_ENABLED:"true",APP_ENV:"test",ADMIN_WEB_ORIGIN:origin,ADMIN_BOOTSTRAP_ACCOUNT:"test.admin",ADMIN_BOOTSTRAP_PASSWORD:"correct-password-123"};
    expect(()=>loadRebuildAdminConfig({...valid,APP_ENV:"production"})).toThrow();
    expect(()=>loadRebuildAdminConfig({...valid,ADMIN_BOOTSTRAP_ACCOUNT:"REPLACE_WITH_TEST_ADMIN_ACCOUNT",ADMIN_BOOTSTRAP_PASSWORD:"REPLACE_WITH_TEST_ADMIN_PASSWORD"})).toThrow();
    expect(loadRebuildAdminConfig(valid)).toMatchObject({environment:"test"});
  });
  it("管理配置不完整直接失败；不设置时保持原游戏入口",()=>{
    expect(loadRebuildAdminConfig({})).toBeUndefined();
    expect(()=>loadRebuildAdminConfig({ADMIN_ENABLED:"true",APP_ENV:"test"})).toThrow();
    expect(()=>loadRebuildAdminConfig({ADMIN_ENABLED:"true",APP_ENV:"invalid",ADMIN_WEB_ORIGIN:origin,ADMIN_BOOTSTRAP_ACCOUNT:"test.admin",ADMIN_BOOTSTRAP_PASSWORD:"long-password-123"})).toThrow();
  });
});
