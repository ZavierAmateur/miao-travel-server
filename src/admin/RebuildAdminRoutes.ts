import {registerAdminAnnouncements, type AnnouncementFiles} from "../routes/announcementRoutes.js";
import type {AnnouncementService} from "../domain/announcement/AnnouncementService.js";
import {AnnouncementError} from "../domain/announcement/AnnouncementErrors.js";
import {AdminFileError} from "../domain/file/AdminFileErrors.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AdminAuthService, AdminIdentity } from "../domain/admin/AdminAuthService.js";
import { AdminAuthError } from "../domain/admin/AdminAuthErrors.js";
import type { ProfilesStore } from "../db/profiles.js";
import { isNumericPlayerId, type PlayerDoc } from "../db/players.js";
import type { LoginPlatform } from "../auth/IdentityProvider.js";
import type { LevelLeaderboardRepository } from "../domain/leaderboard/LevelLeaderboardRepository.js";
import { presentAdminPlayer, type AdminPlayerReader } from "./RebuildAdminPlayers.js";
import { AdminPermission } from "../domain/admin/AdminAccess.js";
import type { AdminAuditRepository } from "../domain/admin/AdminRepositories.js";
import type { PlayersStore } from "../db/players.js";
import { parseAssetAdjustment, RebuildAdminAssets, RebuildAssetAdjustmentError } from "./RebuildAdminAssets.js";

import {parsePlayerDataEdit, RebuildAdminPlayerData} from "./RebuildAdminPlayerData.js";
import {attemptProjection, RebuildLeaderboardService} from "../domain/leaderboard/RebuildLeaderboardService.js";

export interface RebuildAdminOptions {
  auth: AdminAuthService;
  audits: AdminAuditRepository;
  reader: AdminPlayerReader;
  environment: "test" | "production";
  webOrigin: string;
  secureCookie: boolean;
}
export async function registerRebuildAdmin(app: FastifyInstance, options: RebuildAdminOptions, profiles: ProfilesStore, leaderboard: LevelLeaderboardRepository, players: PlayersStore, now: () => number, announcements: AnnouncementService, files: AnnouncementFiles): Promise<void> {
  const assets = new RebuildAdminAssets(players, options.audits, now);
  const playerData=new RebuildAdminPlayerData(players,options.audits,now);
  const ranking=new RebuildLeaderboardService(players,profiles,leaderboard);
  await app.register(function adminRoutes(admin, _pluginOptions, done) {
    const cookieName = `miao_admin_${options.environment}_session`;
    const attempts = new Map<string,{count:number;until:number}>();
    const identity = (value: AdminIdentity) => ({...value,permissions:value.permissions.filter(p=>p === AdminPermission.PlayerRead || p === AdminPermission.AssetsAdjust || p === AdminPermission.ConfigRead || p === AdminPermission.ConfigWrite)});
    const token = (request: FastifyRequest) => {
      const raw = request.headers.cookie?.split(";").map(v=>v.trim()).find(v=>v.startsWith(cookieName + "="));
      if (!raw) return undefined;
      try { return decodeURIComponent(raw.slice(cookieName.length + 1)); } catch { return undefined; }
    };
    const success = (request: FastifyRequest, data: unknown) => ({code:0,msg:"ok",timestamp:now(),requestId:request.id,data});
    const failure = (request: FastifyRequest, reply: FastifyReply, status: number, code: string, msg: string) => reply.code(status).send({code,msg,timestamp:now(),requestId:request.id});
    const serializeCookie = (value: string, maxAge: number) => `${cookieName}=${encodeURIComponent(value)}; Path=/admin/v1; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${options.secureCookie ? "; Secure" : ""}`;
    const requirePermission = async (request: FastifyRequest, permission: AdminPermission) => {
      const session = await options.auth.authenticate(token(request));
      if (!session.identity.permissions.includes(permission))
        throw new RebuildAssetAdjustmentError(403, "ADMIN_PERMISSION_DENIED", "管理操作权限不足");
      return session;
    };
    admin.addHook("onRequest",async(request,reply)=>{
      reply.header("cache-control","no-store").header("x-miao-environment",options.environment);
      const origin = request.headers.origin;
      if ((origin && origin !== options.webOrigin) || (!["GET","HEAD"].includes(request.method) && origin !== options.webOrigin))
        return failure(request,reply,403,"ADMIN_ORIGIN_FORBIDDEN","管理请求来源不受信任");
    });
    admin.setErrorHandler((error,request,reply)=>{
      if (error instanceof AdminFileError || error instanceof AnnouncementError || error instanceof AdminAuthError || error instanceof RebuildAssetAdjustmentError) return failure(request,reply,error.statusCode,error.code,error.message);
      const status = (error as {statusCode?:number}).statusCode;
      if (status && status >= 400 && status < 500) return failure(request,reply,status,"ADMIN_REQUEST_INVALID","管理请求参数无效");
      request.log.error({errorName:error instanceof Error ? error.name : "unknown"},"admin request failed");
      return failure(request,reply,500,"ADMIN_INTERNAL","管理服务暂不可用");
    });
    registerAdminAnnouncements(admin,options,announcements,files,now,token,success);
    admin.get("/environment",request=>success(request,{environment:options.environment,service:"miao-user-rebuild",dataModel:"rebuild-v1",capabilities:["player-read","assets-read","progress-read","leaderboard-read","assets-adjust","announcements",...(files.storage ? ["announcement-images"] : [])]}));
    admin.post<{Body:{account:string;password:string}}>("/auth/login",{schema:{body:{type:"object",additionalProperties:false,required:["account","password"],properties:{account:{type:"string",minLength:1,maxLength:64},password:{type:"string",minLength:1,maxLength:200}}}}},async(request,reply)=>{
      const time = now();
      for (const [ip,value] of attempts) if (value.until <= time) attempts.delete(ip);
      const attempt = attempts.get(request.ip) ?? {count:0,until:time + 600000};
      if (attempt.count >= 10 || (!attempts.has(request.ip) && attempts.size >= 1024)) {
        reply.header("retry-after",600); return failure(request,reply,429,"ADMIN_LOGIN_RATE_LIMITED","登录尝试过于频繁，请稍后重试");
      }
      attempt.count++; attempts.set(request.ip,attempt);
      const result = await options.auth.login(request.body.account,request.body.password,{requestId:request.id,ip:request.ip});
      reply.header("set-cookie",serializeCookie(result.token,Math.max(0,Math.floor((result.expiresAt - now()) / 1000))));
      return success(request,{identity:identity(result.identity),expiresAt:result.expiresAt});
    });
    admin.get("/auth/me",async request=>{
      const result = await options.auth.authenticate(token(request));
      return success(request,{identity:identity(result.identity),expiresAt:result.session.expiresAt});
    });
    admin.post("/auth/logout",async(request,reply)=>{
      await options.auth.logout(token(request),{requestId:request.id,ip:request.ip});
      reply.header("set-cookie",serializeCookie("",0));return success(request,{loggedOut:true});
    });
    const idSchema = {type:"string",pattern:"^[1-9][0-9]{7}$"};
    const platformSchema = {type:"string",enum:["wechat","douyin"]};
    admin.get<{Querystring:{playerId?:string;platform?:LoginPlatform;cursor?:string;limit?:number}}>("/players",{schema:{querystring:{type:"object",additionalProperties:false,properties:{playerId:idSchema,platform:platformSchema,cursor:idSchema,limit:{type:"integer",minimum:1,maximum:50}}}}},async(request)=>{
      await requirePermission(request,AdminPermission.PlayerRead);
      const {playerId,platform,cursor} = request.query, limit = request.query.limit ?? 20;
      const rows = playerId ? [await options.reader.get(playerId)].filter((row): row is PlayerDoc => row !== undefined && (!platform || row.platform === platform))
        : await options.reader.list({limit:limit + 1,...(platform ? {platform} : {}),...(cursor ? {before:cursor} : {})});
      const snapshot = now(), visible = rows.slice(0,limit);
      return success(request,{items:await Promise.all(visible.map(row=>presentAdminPlayer(row,profiles,snapshot))),nextCursor:rows.length > limit ? visible.at(-1)!.playerId : null});
    });
    admin.get<{Params:{playerId:string};Querystring:{platform?:LoginPlatform}}>("/players/:playerId",{schema:{params:{type:"object",required:["playerId"],properties:{playerId:idSchema}},querystring:{type:"object",additionalProperties:false,properties:{platform:platformSchema}}}},async(request,reply)=>{
      await requirePermission(request,AdminPermission.PlayerRead); const row = await options.reader.get(request.params.playerId);
      if (!row || (request.query.platform && row.platform !== request.query.platform)) return failure(request,reply,404,"PLAYER_NOT_FOUND","玩家不存在");
      return success(request,await presentAdminPlayer(row,profiles,now()));
    });
    admin.post<{Params:{playerId:string};Querystring:{platform?:LoginPlatform}}>("/players/:playerId/assets/adjust",{
      schema:{
        params:{type:"object",required:["playerId"],properties:{playerId:idSchema}},
        querystring:{type:"object",additionalProperties:false,properties:{platform:platformSchema}},
      },
    },async request=>{
      const session = await requirePermission(request,AdminPermission.AssetsAdjust);
      const input = parseAssetAdjustment(request.body);
      const result = await assets.adjust(request.params.playerId,request.query.platform,input,{
        adminUserId:session.identity.id,requestId:request.id,ip:request.ip,
      });
      return success(request,{player:await presentAdminPlayer(result.row,profiles,now()),operation:result.operation,alreadyApplied:result.alreadyApplied});
    });
    admin.post<{Params:{playerId:string};Querystring:{platform?:LoginPlatform}}>("/players/:playerId/data",{
      schema:{params:{type:"object",required:["playerId"],properties:{playerId:idSchema}},
        querystring:{type:"object",additionalProperties:false,properties:{platform:platformSchema}}},
    },async request=>{
      const session=await requirePermission(request,AdminPermission.AssetsAdjust);
      const result=await playerData.edit(request.params.playerId,request.query.platform,parsePlayerDataEdit(request.body),{
        adminUserId:session.identity.id,requestId:request.id,ip:request.ip,
      });
      await attemptProjection(()=>ranking.sync(result.row.playerId,result.row.platform),()=>request.log.warn("leaderboard projection failed"));
      return success(request,{player:await presentAdminPlayer(result.row,profiles,now()),alreadyApplied:result.alreadyApplied});
    });
    admin.get<{Querystring:{platform:LoginPlatform;page?:number;playerId?:string;nickName?:string}}>("/leaderboards/level",{schema:{querystring:{type:"object",additionalProperties:false,required:["platform"],properties:{platform:platformSchema,page:{type:"integer",minimum:1,maximum:10000},playerId:idSchema,nickName:{type:"string",maxLength:50}}}}},async request=>{
      await requirePermission(request,AdminPermission.PlayerRead);const q=request.query,page=q.page ?? 1;
      if (q.playerId && !isNumericPlayerId(q.playerId)) throw Object.assign(new Error("invalid"),{statusCode:400});
      const records=await leaderboard.list({platform:q.platform,offset:(page - 1) * 20,limit:21,...(q.playerId ? {playerId:q.playerId} : {}),...(q.nickName ? {nickName:q.nickName} : {})});
      return success(request,{page,pageSize:20,hasMore:records.length > 20,items:records.slice(0,20).map(({entry,rank})=>({rank,playerId:entry.playerId,platform:entry.platform,level:entry.level,nickName:entry.nickName,avatarUrl:entry.avatarUrl,reachedAt:entry.reachedAt,updatedAt:entry.updatedAt}))});
    });
    done();
  },{prefix:"/admin/v1"});
}
