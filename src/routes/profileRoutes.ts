import type {FastifyInstance} from 'fastify';
import type {ProfilesStore} from '../db/profiles.js';
import {validatePlayerProfile} from '../domain/profile/PlayerProfileValidation.js';
import {PlayerProfileValidationError} from '../domain/profile/PlayerProfileErrors.js';
import {RebuildPlayerNotFound,attemptProjection,type RebuildLeaderboardService} from '../domain/leaderboard/RebuildLeaderboardService.js';
import {assetIdentity} from './assetsRoutes.js';
export function registerProfileRoutes(app:FastifyInstance,profiles:ProfilesStore,ranking:RebuildLeaderboardService,now:()=>number=Date.now):void {
 for(const method of ['GET','PUT'] as const)app.route({method,url:'/v1/profile',handler:async(request,reply)=>{
  reply.header('cache-control','no-store');let identity;
  try{identity=await assetIdentity(request);}catch{return reply.code(401).send({code:'AUTH_TOKEN_INVALID'});}
  try{
   await ranking.player(identity.playerId,identity.platform);
   if(method==='GET'){const p=await profiles.get(identity.playerId);return p?{exists:true,...p}:{exists:false,nickName:'',avatarUrl:'',updatedAt:0};}
   const body=request.body as {nickName?:unknown;avatarUrl?:unknown}|null;
   if(!body||typeof body!=='object'||Array.isArray(body))return reply.code(400).send({code:'PROFILE_INVALID'});
   const p={...validatePlayerProfile(body as {nickName:string;avatarUrl:string}),updatedAt:now()};
   await profiles.put(identity.playerId,p);
   await attemptProjection(()=>ranking.updateProfileOnce(identity.playerId,p),()=>request.log.warn('profile leaderboard update failed'));
   return {exists:true,...p};
  }catch(e){
   if(e instanceof PlayerProfileValidationError)return reply.code(400).send({code:'PROFILE_INVALID'});
   if(e instanceof RebuildPlayerNotFound)return reply.code(404).send({code:'PLAYER_NOT_FOUND'});
   request.log.warn({errorName:e instanceof Error?e.name:'unknown'},'profile request failed');return reply.code(500).send({code:'INTERNAL'});
  }
 }});
}
