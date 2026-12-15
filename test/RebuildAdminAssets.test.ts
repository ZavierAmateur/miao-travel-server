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
    expect((await f.players.getById(id))?.assets).toMatchObject({energyFullAt:now});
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

const editUrl = '/admin/v1/players/' + playerId + '/data';
const dataEdit = (changes: Record<string, number>, values: Record<string, number>, opId = 'edit-user-0001') => ({
  opId, changes, expected: {adminRevision:0, walletRevision:0, values},
});
describe('统一编辑用户数据（关卡调整与重置）', () => {
  it('一次更新金币、体力、全部道具和关卡，游戏和全服榜读取一致，旧通关上传不回退', async () => {
    const f = await fixture();
    const changes = {coins:500,energy:6,undo:8,refresh:9,hint:10,noAd:11,currentLevel:25};
    const input = dataEdit(changes,{coins:300,energy:10,undo:2,refresh:3,hint:4,noAd:5,currentLevel:16});
    const r = await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:input});
    expect(r.statusCode).toBe(200);
    expect(r.json<{data:{player:unknown}}>().data.player).toMatchObject({assets:{coins:500,energy:6,energyRecoverAt:now+300000,adminRevision:1,walletRevision:1,tools:{undo:8,refresh:9,hint:10,noAd:11}},progress:{highestClearedLevel:24,currentLevel:25}});
    expect((await f.game('/v1/assets')).json()).toMatchObject({highestClearedLevel:24,coins:500,energy:6,tools:{undo:8,refresh:9,hint:10,noAd:11}});
    expect((await f.game('/v1/saves/sync',{highestClearedLevel:18})).json()).toMatchObject({highestClearedLevel:24});
    expect((await f.game('/v1/leaderboard/level')).json<{self:unknown}>().self).toMatchObject({level:25});
    expect(f.audits.logs.filter(log=>log.action==='player.data.edit')).toHaveLength(1);
  });
  it('后台回退重置存档版本，旧离线进度不能复活，榜单降级且资产保留', async () => {
    const f=await fixture();
    const send=(level:number,old:number,op:string)=>f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({currentLevel:level},{currentLevel:old},op)});
    await f.game('/v1/saves/sync',{highestClearedLevel:15});
    expect((await send(9,16,'rollback-1')).statusCode).toBe(200);
    expect((await send(9,16,'rollback-1')).statusCode).toBe(200);
    expect((await f.game('/v1/assets')).json()).toMatchObject({highestClearedLevel:8,progressRevision:1});
    expect((await f.game('/v1/saves/sync',{highestClearedLevel:40})).json()).toMatchObject({highestClearedLevel:8,progressRevision:1});
    expect((await f.game('/v1/leaderboard/level')).json()).toMatchObject({self:{level:9}});
    expect((await f.game('/v1/saves/sync',{highestClearedLevel:9,progressRevision:1})).json()).toMatchObject({highestClearedLevel:9,progressRevision:1});
    expect((await send(1,10,'rollback-2')).statusCode).toBe(200);
    expect((await send(1,1,'rollback-3')).statusCode).toBe(200);
    const row=await f.players.getById(id);
    expect(row?.save).toMatchObject({highestClearedLevel:0,progressRevision:3});
    expect(row?.assets).toEqual(initialAssets);
    expect((await f.game('/v1/leaderboard/level')).json()).toMatchObject({self:{level:1}});
  });
  it('保存目标已被玩家达到时不重复清理棋盘',async()=>{
    const f=await fixture();const original=await f.players.getById(id);
    const equal = await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({currentLevel:16},{currentLevel:10},'edit-equal-1')});
    expect(equal.statusCode).toBe(200);expect((await f.players.getById(id))?.save).toEqual(original?.save);
  });
  it('管理员看到16关准备改20关，保存前游戏已到26关时拒绝，不能降低新进度', async () => {
    const f = await fixture();await f.game('/v1/saves/sync',{highestClearedLevel:25});
    const r=await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({coins:500,currentLevel:20},{coins:300,currentLevel:16})});
    expect(r.statusCode).toBe(409);expect((await f.players.getById(id))?.assets).toEqual(initialAssets);
    expect((await f.players.getById(id))?.save).toMatchObject({highestClearedLevel:25});
  });
  it('CAS中途被玩家通关抢先写入会重新判断，禁止旧目标覆盖新进度', async () => {
    const f=await fixture();const write=f.players.updateRewardFieldsIfUnchanged.bind(f.players);let first=true;
    vi.spyOn(f.players,'updateRewardFieldsIfUnchanged').mockImplementation(async(key,before,patch)=>{
      if(first){first=false;await f.players.updateProgressIfUnchanged(id,{highestClearedLevel:15,saveUpdatedAt:2},{highestClearedLevel:30,saveUpdatedAt:now});}
      return write(key,before,patch);
    });
    const r=await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({currentLevel:20},{currentLevel:16})});
    expect(r.statusCode).toBe(409);expect((await f.players.getById(id))?.save).toMatchObject({highestClearedLevel:30});
  });
  it('重复保存、网络重试仅写一次；同编号换内容被拒绝', async () => {
    const f=await fixture();const input=dataEdit({coins:400,currentLevel:20},{coins:300,currentLevel:16});
    const send=(payload:object)=>f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload});
    expect((await send(input)).statusCode).toBe(200);const saved=await f.players.getById(id);
    expect((await send(input)).json<{data:{alreadyApplied:boolean}}>().data.alreadyApplied).toBe(true);expect(await f.players.getById(id)).toEqual(saved);
    expect((await send({...input,changes:{coins:600,currentLevel:20}})).statusCode).toBe(409);
  });
  it('只改关卡不读写金币、体力、道具及奖励，不要求已初始化资产', async () => {
    const f=await fixture({assets:undefined,wallet:undefined});
    const r=await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({currentLevel:150},{currentLevel:16})});
    expect(r.statusCode).toBe(200);const row=await f.players.getById(id);
    expect(row?.save).toMatchObject({highestClearedLevel:149});expect(row).not.toHaveProperty('assets');expect(row?.rewards).toEqual({sevenSign:initialSign});
  });
  it('只改道具不会覆盖期间赚到的金币，选中修改的道具变化则409', async () => {
    const f=await fixture();await f.game('/v1/assets/coins/apply',{seq:1,opId:'coin-1-gain',kind:'reward',source:'gameplay',delta:30});
    const send=(payload:object)=>f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload});
    expect((await send(dataEdit({hint:7},{hint:4}))).statusCode).toBe(200);
    expect((await f.players.getById(id))?.assets).toMatchObject({coins:330,tools:{hint:7}});
    expect((await send({...dataEdit({hint:8},{hint:4},'edit-stale-1'),expected:{adminRevision:1,walletRevision:1,values:{hint:4}}})).statusCode).toBe(409);
  });
  it('校验关卡边界、非整数、空变更、额外字段及每个字段原值，不写入非法数据', async () => {
    const f=await fixture();const original=await f.players.getById(id);
    for(const bad of [dataEdit({currentLevel:0},{currentLevel:16}),dataEdit({currentLevel:151},{currentLevel:16}),dataEdit({currentLevel:20.5},{currentLevel:16}),dataEdit({coins:-1},{coins:300}),dataEdit({energy:11},{energy:10}),dataEdit({hint:10000},{hint:4}),dataEdit({},{}),dataEdit({coins:500},{}),{...dataEdit({coins:500},{coins:300}),other:true},dataEdit({level:25},{level:16})]){
      expect((await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:bad})).statusCode).toBe(400);
    }
    expect(await f.players.getById(id)).toEqual(original);
  });
  it('保留鉴权、来源校验和平台隔离，匿名及只读账号不能修改', async () => {
    const f=await fixture();const payload=dataEdit({currentLevel:20},{currentLevel:16});
    expect((await f.app.inject({method:'POST',url:editUrl,headers:{origin},payload})).statusCode).toBe(401);
    expect((await f.app.inject({method:'POST',url:editUrl,headers:{origin:'https://untrusted.example',cookie:f.cookie},payload})).statusCode).toBe(403);
    expect((await f.app.inject({method:'POST',url:editUrl+'?platform=douyin',headers:{origin,cookie:f.cookie},payload})).statusCode).toBe(404);
    const admin=await f.users.findByAccount('test.admin');await f.users.save({...admin!,role:'operator'});
    expect((await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload})).statusCode).toBe(403);
  });
  it('审计失败后的同编号重试补审计，不再次改资产或关卡', async () => {
    const audits=new InMemoryAdminAuditRepository(),f=await fixture({},audits);const append=audits.append.bind(audits);let fail=true;
    vi.spyOn(audits,'append').mockImplementation(log=>{if(log.action==='player.data.edit' && fail){fail=false;return Promise.reject(Error('audit unavailable'));}return append(log);});
    const payload=dataEdit({coins:400,currentLevel:25},{coins:300,currentLevel:16});
    const send=()=>f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload});
    expect((await send()).statusCode).toBe(500);const saved=await f.players.getById(id);
    expect((await send()).json<{data:{alreadyApplied:boolean}}>().data.alreadyApplied).toBe(true);expect(await f.players.getById(id)).toEqual(saved);
    expect(audits.logs.filter(log=>log.action==='player.data.edit')).toHaveLength(1);
  });
});


describe('编辑用户数据并发重试',()=>{
  it('相同操作在读玩家和查询审计之间被另一请求提交，仍返回已成功而不是冲突',async()=>{
    const f=await fixture(),has=f.audits.has.bind(f.audits);
    let release!:(value:boolean)=>void,arrived!:()=>void;
    const waiting=new Promise<void>(resolve=>{arrived=resolve;});
    vi.spyOn(f.audits,'has').mockImplementationOnce(()=>{arrived();return new Promise<boolean>(resolve=>{release=resolve;});}).mockImplementation(has);
    const payload=dataEdit({coins:400},{coins:300});
    const send=()=>f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload});
    const first=send();void first.then(()=>{});await waiting;
    const second=await send();expect(second.statusCode).toBe(200);
    release(true);const replay=await first;
    expect(replay.statusCode).toBe(200);expect(replay.json<{data:{alreadyApplied:boolean}}>().data.alreadyApplied).toBe(true);
    expect((await f.players.getById(id))?.assets).toMatchObject({coins:400,adminRevision:1});
    expect((await f.players.getById(id))?.wallet).toMatchObject({revision:1});
  });
});


describe('用户数据编辑资产边界',()=>{
  it('修改金币前钱包已消费则整单拒绝，不覆盖消费也不提交关卡',async()=>{
    const f=await fixture();await f.game('/v1/assets/coins/apply',{seq:1,opId:'coin-1-spend',kind:'spend',source:'spend',delta:-20});
    const r=await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({coins:500,currentLevel:25},{coins:300,currentLevel:16})});
    expect(r.statusCode).toBe(409);const row=await f.players.getById(id);expect(row?.assets).toMatchObject({coins:280});expect(row?.save).toMatchObject({highestClearedLevel:15});
  });
  it('同次设置缺失的全部道具和自然恢复后的体力，完整保留所有目标值',async()=>{
    const f=await fixture({assets:{coins:300,energy:6,energyMax:10,energyRecoverAt:now-300000}});
    const r=await f.app.inject({method:'POST',url:editUrl,headers:{origin,cookie:f.cookie},payload:dataEdit({energy:9,undo:5,refresh:6,hint:7,noAd:8},{energy:8,undo:0,refresh:0,hint:0,noAd:0})});
    expect(r.statusCode).toBe(200);expect((await f.players.getById(id))?.assets).toMatchObject({coins:300,energy:9,energyRecoverAt:now+300000,tools:{undo:5,refresh:6,hint:7,noAd:8}});
  });
});

it('includes only valid progress in the existing asset read, without fetching the player twice',async()=>{
  const f=await fixture({save:{highestClearedLevel:18,saveUpdatedAt:2,privateData:'hidden'}});
  await f.game('/v1/assets');
  const reads=vi.spyOn(f.players,'getById');
  const data=(await f.game('/v1/assets')).json<unknown>();
  expect(reads).toHaveBeenCalledTimes(1);
  expect(data).toMatchObject({coins:300,highestClearedLevel:18});
  expect(data).not.toHaveProperty('save');
  expect(data).not.toHaveProperty('privateData');
  const broken=await fixture({save:{highestClearedLevel:1.5,saveUpdatedAt:2}});
  const assets=(await broken.game('/v1/assets')).json<{coins:number}>();
  expect(assets.coins).toBe(300);
  expect(assets).not.toHaveProperty('highestClearedLevel');
});
