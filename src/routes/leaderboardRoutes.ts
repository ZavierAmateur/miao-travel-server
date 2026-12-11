import type {FastifyInstance} from 'fastify';
import {attemptProjection,RebuildPlayerNotFound,type RebuildLeaderboardService} from '../domain/leaderboard/RebuildLeaderboardService.js';
import {assetIdentity} from './assetsRoutes.js';
export function registerLeaderboardRoutes(app:FastifyInstance,ranking:RebuildLeaderboardService):void{
 app.get('/v1/leaderboard/level',async(request,reply)=>{
  reply.header('cache-control','no-store');let identity;
  try{identity=await assetIdentity(request);}catch{return reply.code(401).send({code:'AUTH_TOKEN_INVALID'});}
  const q=request.query as {offset?:unknown;limit?:unknown};
  const integer=(v:unknown,fallback:number)=>v===undefined?fallback:typeof v==='string'&&/^\d+$/.test(v)?Number(v):NaN;
  const offset=integer(q.offset,0),limit=integer(q.limit,20);
  if(!Number.isSafeInteger(offset)||offset<0||offset>1000000||!Number.isSafeInteger(limit)||limit<1)return reply.code(400).send({code:'REQUEST_INVALID'});
  try{
   await ranking.player(identity.playerId,identity.platform);
   await attemptProjection(()=>ranking.sync(identity.playerId,identity.platform),()=>request.log.warn('leaderboard repair failed'));
   return await ranking.page(identity.playerId,identity.platform,offset,Math.min(limit,50));
  }catch(e){
   if(e instanceof RebuildPlayerNotFound)return reply.code(404).send({code:'PLAYER_NOT_FOUND'});
   request.log.warn({errorName:e instanceof Error?e.name:'unknown'},'leaderboard read failed');return reply.code(500).send({code:'INTERNAL'});
  }
 });
}
