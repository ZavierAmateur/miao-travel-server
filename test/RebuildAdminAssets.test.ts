import {afterEach, describe, expect, it, vi} from "vitest";
import type {FastifyInstance} from "fastify";
import {buildLoginApp} from "../src/loginApp.js";
import {MemoryPlayers, type PlayerDoc} from "../src/db/players.js";
import {AdminAuthService} from "../src/domain/admin/AdminAuthService.js";
import {InMemoryAdminAuditRepository, InMemoryAdminSessionRepository, InMemoryAdminUserRepository} from "../src/infrastructure/repositories/InMemoryAdminRepositories.js";
import type {AdminAuditRepository} from "../src/domain/admin/AdminRepositories.js";
import {CloudBaseAdminAuditRepository} from "../src/infrastructure/repositories/CloudBaseAdminRepositories.js";
import type {CloudBaseCollectionReference} from "../src/infrastructure/persistence/CloudBaseDatabase.js";

const origin = "https://admin-test.sujiegame.com";
const playerId = "10000002", id = "p_" + playerId;
const adjustUrl = "/admin/v1/players/" + playerId + "/assets/adjust";
const now = 1800000000000;
const apps: FastifyInstance[] = [];
const initialAssets = {coins:300,energy:10,energyMax:10,energyRecoverAt:0,tools:{undo:2,refresh:3,hint:4,noAd:5}};
const initialSign = {progress:0,lastDate:"",firstSevenGot:false};
const charge = {opId:"12345678-1234-4234-8234-123456789abc",levelId:"6"};

afterEach(async () => {vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close()));});

async function fixture(override: Partial<PlayerDoc> = {}, adjustmentAudits?: AdminAuditRepository) {
  const players = new MemoryPlayers();
  const row: PlayerDoc = {_id:id,kind:"player",playerId,platform:"wechat",appId:"wx-test",openId:"private-test-id",createdAt:1,lastLoginAt:2,
    wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null},assets:initialAssets,save:{highestClearedLevel:15,saveUpdatedAt:2},rewards:{sevenSign:initialSign},...override};
  if (override.assets === undefined && Object.hasOwn(override,"assets")) delete row.assets;
  if (override.rewards === undefined && Object.hasOwn(override,"rewards")) delete row.rewards;
  await players.create(row);
  const audits = new InMemoryAdminAuditRepository(), users = new InMemoryAdminUserRepository();
  const auth = new AdminAuthService({users,sessions:new InMemoryAdminSessionRepository(),audits,now:()=>now});
  await auth.ensureBootstrapAdmin("test.admin","correct-test-password","测试管理员");
  const app = await buildLoginApp({players,jwtSecret:"test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz",now:()=>now,
    providers:{},admin:{auth,audits:adjustmentAudits ?? audits,reader:{get:key=>players.getById("p_"+key),list:()=>Promise.resolve([])},environment:"test",webOrigin:origin,secureCookie:true}});
  apps.push(app);
  const login = () => app.inject({method:"POST",url:"/admin/v1/auth/login",headers:{origin},payload:{account:"test.admin",password:"correct-test-password"}});
  const getCookie = async () => ((await login()).headers["set-cookie"] as string).split(";")[0]!;
  const cookie = await getCookie();
  const authorization = "Bearer " + app.jwt.sign({playerId,platform:"wechat"});
  const adjust = (asset:string,delta:number,expectedRevision=0,opId="admin-op-0001",extra:{url?:string;reason?:string;session?:string;walletRevision?:number}={}) =>
    app.inject({method:"POST",url:extra.url ?? adjustUrl,headers:{origin,cookie:extra.session ?? cookie},payload:{asset,delta,expectedRevision,...(asset==="coins"?{expectedWalletRevision:extra.walletRevision??expectedRevision}:{}),opId,reason:extra.reason ?? "  校正测试库存  "}});
  const game = (url:string,payload?:object) => app.inject({method:payload ? "POST":"GET",url,headers:{authorization,"x-miao-wallet-version":"2"},...(payload?{payload}:{})});
  return {app,players,users,audits,authorization,cookie,getCookie,adjust,game,row};
}

describe("重构玩家后台资产调整",()=>{
  it("金币扣发直接落单余额，游戏回执在后台调整后仍可恢复",async()=>{
    const f=await fixture();
    const input={seq:1,opId:'coin-1-retry',kind:'reward',source:'gameplay',delta:25};
    const reward=(await f.game('/v1/assets/coins/apply',input)).json<{lastClientReceipt:unknown}>();
    expect(reward).toMatchObject({coins:325,walletRevision:1});
    expect((await f.adjust('coins',-250)).statusCode).toBe(409);
    const r=await f.adjust('coins',-250,0,'admin-op-0001',{walletRevision:1});
    expect(r.statusCode).toBe(200);
    expect(r.json<{data:unknown}>().data).toMatchObject({operation:{before:325,after:75},player:{assets:{coins:75,adminRevision:1,walletRevision:2}}});
    expect((await f.game('/v1/assets/coins/apply',input)).json()).toMatchObject({coins:75,lastClientReceipt:reward.lastClientReceipt});
    const detail=await f.app.inject({url:'/admin/v1/players/'+playerId,headers:{cookie:f.cookie}});
    expect(detail.body).not.toMatch(/totalCoins|sevenSignCoins|adminCoinsDelta|opId|校正测试库存|private-test-id/);
  });
  it("增减所有道具和体力，并保留自然恢复节点",async()=>{
    const f=await fixture({assets:{...initialAssets,energy:6,energyRecoverAt:now-300000}});
    let revision=0;
    const energyAdd=await f.adjust("energy",1,revision++,"energy-add-1");
    expect(energyAdd.statusCode).toBe(200);
    expect(energyAdd.json<{data:unknown}>().data).toMatchObject({operation:{before:8,after:9},player:{assets:{energyRecoverAt:now+300000}}});
    const full=await f.adjust("energy",1,revision++,"energy-add-2");
    expect(full.json<{data:unknown}>().data).toMatchObject({operation:{before:9,after:10},player:{assets:{energyRecoverAt:0}}});
    const energyRemove=await f.adjust("energy",-2,revision++,"energy-sub-1");
    expect(energyRemove.json<{data:unknown}>().data).toMatchObject({operation:{before:10,after:8},player:{assets:{energyRecoverAt:now+300000}}});
    for(const [asset,before] of Object.entries(initialAssets.tools)) {
      for(const [start,delta] of [[before,3],[before+3,-1]] as const) {
        const r=await f.adjust(asset,delta,revision,"tools-op-"+revision);
        expect(r.statusCode).toBe(200);
        expect(r.json<{data:unknown}>().data).toMatchObject({operation:{before:start,after:start+delta},player:{assets:{adminRevision:++revision,tools:{[asset]:start+delta}}}});
      }
    }
    expect((await f.game("/v1/assets")).json()).toMatchObject({energy:8,energyRecoverAt:now+300000,adminRevision:11,tools:{undo:4,refresh:5,hint:6,noAd:7}});
  });
  it("仅授权写可初始化缺失字段，保留最高关卡及已有记录",async()=>{
    const f=await fixture();
    const legacyId = "10000003";
    const legacy = {_id:"p_"+legacyId,kind:"player",playerId:legacyId,platform:"douyin",appId:"tt-test",openId:"other",createdAt:1,lastLoginAt:1,save:{highestClearedLevel:15,saveUpdatedAt:1}} as const;
    await f.players.create(legacy);
    const legacyUrl = "/admin/v1/players/"+legacyId;
    expect((await f.app.inject({url:legacyUrl,headers:{cookie:f.cookie}})).json<{data:unknown}>().data).toMatchObject({assets:null});
    expect(await f.players.getById(legacy._id)).toEqual(legacy);
    expect((await f.adjust("energy",1,0,"legacy-bad",{url:legacyUrl+"/assets/adjust"})).statusCode).toBe(500);
    expect(await f.players.getById(legacy._id)).toEqual(legacy);
    // Explicit migration precedes the first approved adjustment of a legacy player.
    const {migratePlayerWallet}=await import('../src/domain/gold/CoinBalance.js');
    await migratePlayerWallet(f.players,legacy._id,false);
    const result=await f.adjust("hint",2,0,"legacy-add",{url:legacyUrl+"/assets/adjust?platform=douyin"});
    expect(result.statusCode).toBe(200);
    expect(result.json<{data:unknown}>().data).toMatchObject({player:{platform:"douyin",assets:{tools:{hint:2},adminRevision:1},progress:{highestClearedLevel:15}}});
    expect((await f.players.getById(legacy._id))?.rewards).toMatchObject({sevenSign:{progress:0},toolOps:{opIds:[]}});
  });
  it("拒绝非法参数、越界、跨平台、游戏JWT和只有读取权限的会话",async()=>{
    const f=await fixture();
    const base={asset:"coins",delta:1,expectedRevision:0,expectedWalletRevision:0,opId:"admin-op-0001",reason:"合法原因"};
    for(const payload of [
      {...base,asset:"save"},{...base,delta:"1"},{...base,delta:0},{...base,delta:1.5},{...base,delta:Number.MAX_SAFE_INTEGER+1},
      {...base,reason:"  一  "},{...base,reason:"文".repeat(201)},{...base,opId:"invalid_123"},{...base,expectedRevision:-1},
      {...base,expectedRevision:"0"},{...base,unexpected:true},
      {...base,delta:-301},{...base,delta:99999999},{...base,asset:"energy",delta:1},{...base,asset:"undo",delta:-3},
      {...base,asset:"noAd",delta:9995},
    ])expect((await f.app.inject({method:"POST",url:adjustUrl,headers:{origin,cookie:f.cookie},payload})).statusCode,JSON.stringify(payload)).toBe(400);
    expect((await f.app.inject({method:"POST",url:adjustUrl,headers:{origin,authorization:f.authorization},payload:base})).statusCode).toBe(401);
    expect((await f.adjust("coins",1,0,"admin-op-0001",{url:adjustUrl+"?platform=douyin"})).statusCode).toBe(404);
    const user=await f.users.findByAccount("test.admin");
    await f.users.save({...user!,role:"operator"});
    expect((await f.adjust("coins",1)).statusCode).toBe(403);
    expect(await f.players.getById(id)).toEqual(f.row);
  });
  it("重复操作只执行一次，拒绝复用不同意图及已被淘汰的旧请求",async()=>{
    const f=await fixture();
    const [a,b]=await Promise.all([f.adjust("coins",1),f.adjust("coins",1)]);
    expect([a.statusCode,b.statusCode]).toEqual([200,200]);
    expect([a,b].map(r=>r.json<{data:{alreadyApplied:boolean}}>().data.alreadyApplied).sort()).toEqual([false,true]);
    expect((await f.adjust("coins",2)).statusCode).toBe(409);
    expect((await f.adjust("coins",1,1)).statusCode).toBe(409);
    expect((await f.adjust("coins",1,0,"other-op-0001")).statusCode).toBe(409);
    for(let rev=1;rev<=32;rev++)expect((await f.adjust("coins",1,rev,"window-op-"+rev)).statusCode).toBe(200);
    expect((await f.adjust("coins",1)).statusCode).toBe(409);
    expect((await f.adjust("coins",5,33,"admin-op-0001",{reason:"另一种调整"})).statusCode).toBe(409);
    expect(f.audits.logs.filter(log=>log.metadata?.opId==="admin-op-0001")).toEqual([
      expect.objectContaining({reason:"校正测试库存",metadata:{opId:"admin-op-0001",asset:"coins",delta:1,before:300,after:301,adminRevision:1}}),
    ]);
    const row=await f.players.getById(id);
    expect(row?.assets).toMatchObject({adminRevision:33,coins:333});
    expect((row as PlayerDoc & {adminAssetOps:unknown[]}).adminAssetOps).toHaveLength(32);
  });
  it("资产写入后审计失败，同opId补写稳定审计且保留首次操作结果",async()=>{
    const f=await fixture();
    const append=f.audits.append.bind(f.audits);
    const writes=vi.spyOn(f.audits,"append").mockImplementationOnce(async log=>{await append(log);throw new Error("audit uncertain");});
    expect((await f.adjust("coins",-2)).statusCode).toBe(500);
    expect((await f.players.getById(id))?.assets).toMatchObject({coins:298,adminRevision:1});
    const retried=await f.adjust("coins",-2);
    expect(retried.statusCode).toBe(200);
    expect(retried.json<{data:unknown}>().data).toMatchObject({alreadyApplied:true,operation:{before:300,after:298}});
    expect(f.audits.logs.filter(log=>log.action==="assets.adjust")).toEqual([expect.objectContaining({
      action:"assets.adjust",createdAt:now,targetPlayerId:playerId,reason:"校正测试库存",
      metadata:{opId:"admin-op-0001",asset:"coins",delta:-2,before:300,after:298,adminRevision:1},
    })]);
    expect(writes.mock.calls[0]).toEqual(writes.mock.calls[1]);
  });
  it("未写入审计的历史项只有稳定审计补写成功后才允许淘汰",async()=>{
    const f=await fixture();
    const append=f.audits.append.bind(f.audits);
    let auditAvailable=false;
    vi.spyOn(f.audits,"append").mockImplementation(log=>{
      if (log.metadata?.opId==="admin-op-0001" && !auditAvailable) return Promise.reject(new Error("audit unavailable"));
      return append(log);
    });
    expect((await f.adjust("coins",1)).statusCode).toBe(500);
    for(let rev=1;rev<32;rev++)expect((await f.adjust("coins",1,rev,"window-op-"+rev)).statusCode).toBe(200);
    expect((await f.adjust("coins",1,32,"window-op-32")).statusCode).toBe(500);
    expect((await f.players.getById(id))?.assets).toMatchObject({adminRevision:32,coins:332});
    expect((await f.players.getById(id))?.adminAssetOps).toEqual(expect.arrayContaining([expect.objectContaining({opId:"admin-op-0001"})]));
    auditAvailable=true;
    expect((await f.adjust("coins",1,32,"window-op-32")).statusCode).toBe(200);
    expect((await f.players.getById(id))?.adminAssetOps).not.toEqual(expect.arrayContaining([expect.objectContaining({opId:"admin-op-0001"})]));
    expect(f.audits.logs.filter(log=>log.metadata?.opId==="admin-op-0001")).toEqual([
      expect.objectContaining({metadata:{opId:"admin-op-0001",asset:"coins",delta:1,before:300,after:301,adminRevision:1}}),
    ]);
  });
  it("CloudBase 返回失败码时回报审计失败，重试补写同一文档",async()=>{
    const set=vi.fn().mockResolvedValueOnce({requestId:"failed",code:"DATABASE_REQUEST_FAILED"}).mockResolvedValue({requestId:"ok"});
    const get=vi.fn().mockResolvedValue({requestId:"missing",code:"DOCUMENT_NOT_FOUND"});
    const doc=vi.fn(()=>({get,set}));
    const f=await fixture({},new CloudBaseAdminAuditRepository({doc} as unknown as CloudBaseCollectionReference));
    expect((await f.adjust("energy",-1)).statusCode).toBe(500);
    const retry=await f.adjust("energy",-1);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<{data:unknown}>().data).toMatchObject({alreadyApplied:true,player:{assets:{energy:9,adminRevision:1}}});
    expect(doc.mock.calls[1]).toEqual(doc.mock.calls[2]);
    expect(set.mock.calls[0]).toEqual(set.mock.calls[1]);
  });
  it("CloudBase 审计查询失败时拒绝新操作，避免把重复编号当作不存在",async()=>{
    const get=vi.fn().mockResolvedValue({requestId:"failed",code:"DATABASE_REQUEST_FAILED",message:"permission denied"});
    const set=vi.fn().mockResolvedValue({requestId:"ok"});
    const f=await fixture({},new CloudBaseAdminAuditRepository({doc:()=>({get,set})} as unknown as CloudBaseCollectionReference));
    expect((await f.adjust("energy",-1)).statusCode).toBe(500);
    expect(await f.players.getById(id)).toEqual(f.row);
    expect(set).not.toHaveBeenCalled();
  });
  it("签到与后台加币并发时按当刻余量发放并保留资格",async()=>{
    const f=await fixture({assets:{...initialAssets,coins:99999980},rewards:{sevenSign:initialSign,toolOps:{opIds:[]}}});
    const write=f.players.updateRewardFieldsIfUnchanged.bind(f.players);
    vi.spyOn(f.players,"updateRewardFieldsIfUnchanged").mockImplementationOnce(async(...args)=>{
      expect((await f.adjust('coins',10)).statusCode).toBe(200);
      return write(...args);
    });
    const businessDate=new Date(now+8*3600000).toISOString().slice(0,10);
    const sign=()=>f.game('/v1/checkin/seven',{businessDate});
    expect((await sign()).json()).toMatchObject({coins:99999999,walletRevision:2,rewards:[{count:9}]});
    expect((await sign()).json()).toMatchObject({coins:99999999,walletRevision:2,rewards:[]});
  });
  it("后台调整保留游戏体力、广告、道具和签到的既有幂等记录",async()=>{
    const f=await fixture();
    const tools={opId:"game-tools-op",delta:{undo:-1}};
    const ad={claimId:"game-ad-operation"};
    expect((await f.game("/v1/runs/start",charge)).statusCode).toBe(200);
    expect((await f.game("/v1/assets/energy/ad",ad)).statusCode).toBe(200);
    expect((await f.game("/v1/assets/tools/apply",tools)).statusCode).toBe(200);
    expect((await f.game("/v1/checkin/seven",{businessDate:new Date(now+8*3600000).toISOString().slice(0,10)})).statusCode).toBe(200);
    expect((await f.adjust("energy",-2)).statusCode).toBe(200);
    expect((await f.adjust("undo",3,1,"tools-adjust-2")).statusCode).toBe(200);
    expect((await f.game("/v1/runs/start",charge)).json()).toMatchObject({energy:8,adminRevision:2});
    expect((await f.game("/v1/assets/energy/ad",ad)).json()).toMatchObject({energy:8,adEnergyCount:1,adminRevision:2});
    expect((await f.game("/v1/assets/tools/apply",tools)).json()).toMatchObject({tools:{undo:4},toolOps:[tools.opId],adminRevision:2});
    expect((await f.game("/v1/checkin/seven",{businessDate:new Date(now+8*3600000).toISOString().slice(0,10)})).json()).toMatchObject({coins:400,adminRevision:2});
  });
});

it("同操作审计查询跨过另一并行提交时，两笔都返回已有的同一结果",async()=>{
  const f=await fixture();
  let unblock!:()=>void, reached!:()=>void;
  const gate=new Promise<void>(resolve=>{unblock=resolve;});
  const waiting=new Promise<void>(resolve=>{reached=resolve;});
  const has=f.audits.has.bind(f.audits);
  vi.spyOn(f.audits,"has").mockImplementationOnce(async key=>{reached();await gate;return has(key);});
  const first=f.adjust("coins",7);
  await waiting;
  let second;
  try {second=await f.adjust("coins",7);} finally {unblock();}
  const replay=await first;
  expect(second.statusCode).toBe(200);
  expect(replay.statusCode).toBe(200);
  const settled=second.json<{data:{operation:unknown;alreadyApplied:boolean}}>().data;
  expect(settled.alreadyApplied).toBe(false);
  expect(replay.json()).toMatchObject({data:{alreadyApplied:true,operation:settled.operation}});
  expect((await f.players.getById(id))?.assets).toMatchObject({coins:307,adminRevision:1});
  expect(f.audits.logs.filter(e=>e.action==="assets.adjust")).toHaveLength(1);
});
