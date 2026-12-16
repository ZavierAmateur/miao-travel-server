import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayersStore,PlayerDoc,PlayerProgress} from '../../db/players.js';
import type {ProfilesStore,ProfileDoc} from '../../db/profiles.js';
import type {LevelLeaderboardRepository} from './LevelLeaderboardRepository.js';
import {scoreAlreadyApplied} from './LevelLeaderboard.js';
export class RebuildPlayerNotFound extends Error {}
export const REBUILD_MAX_LEVEL=150;
/** Bounds response latency, not database execution: late writes remain safe through CAS. */
export async function attemptProjection(work:()=>Promise<unknown>,failed:()=>void=()=>{}):Promise<void>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 const task=Promise.resolve().then(work).then(()=>{},()=>{failed();});
 try{await Promise.race([task,new Promise<void>(r=>{timer=setTimeout(r,300);})]);}
 finally{if(timer)clearTimeout(timer);}
}
export class RebuildLeaderboardService {
 constructor(private readonly players:PlayersStore,private readonly profiles:ProfilesStore,private readonly leaderboard:LevelLeaderboardRepository){}
 async player(playerId:string,platform:LoginPlatform):Promise<PlayerDoc>{
  const p=await this.players.getById('p_'+playerId);
  if(!p||p.kind!=='player'||p._id!=='p_'+playerId||p.playerId!==playerId||p.platform!==platform)throw new RebuildPlayerNotFound();
  return p;
 }
 async sync(playerId:string,platform:LoginPlatform):Promise<void>{
  const p=await this.player(playerId,platform),save=p.save as PlayerProgress|undefined;
  if(save!==undefined&&(!save||!Number.isSafeInteger(save.highestClearedLevel)||save.highestClearedLevel<0||save.highestClearedLevel>99999||!Number.isSafeInteger(save.saveUpdatedAt)||save.saveUpdatedAt<0))throw new Error('SAVE_INVALID');
  return this.syncConfirmed(playerId, platform, save ?? {highestClearedLevel:0, saveUpdatedAt:p.createdAt});
 }
 /** Only use the authenticated row or the read-back after a successful conditional write. */
 async syncConfirmed(playerId:string,platform:LoginPlatform,save:PlayerProgress):Promise<void>{
  const level=Math.min(save.highestClearedLevel+1,REBUILD_MAX_LEVEL);
  const existing=await this.leaderboard.findByPlayerId(playerId);
  if(existing&&existing.platform!==platform)throw new Error('LEADERBOARD_PLATFORM_INVALID');
  const revision=save?.progressRevision ? {progressRevision:save.progressRevision} : {};
  if(existing&&scoreAlreadyApplied(existing,{level,...revision}))return;
  const profile=await this.profiles.get(playerId);
  await this.leaderboard.upsertScore({playerId,platform,level,...revision,nickName:profile?.nickName??'',avatarUrl:profile?.avatarUrl??'',updatedAt:save.saveUpdatedAt});
 }
 updateProfileOnce(playerId:string,profile:ProfileDoc):Promise<void>{return this.leaderboard.updateProfile(playerId,profile);}
 async page(playerId:string,platform:LoginPlatform,offset:number,limit:number){
  const [records,own]=await Promise.all([this.leaderboard.list({platform,offset,limit}),this.leaderboard.list({platform,playerId,offset:0,limit:1})]);
  return {entries:records.map(({entry,rank})=>({rank,level:entry.level,nickName:entry.nickName,avatarUrl:entry.avatarUrl,reachedAt:entry.reachedAt,isSelf:entry.playerId===playerId})),
   self:own[0]?{rank:own[0].rank,level:own[0].entry.level,reachedAt:own[0].entry.reachedAt}:null};
 }
}
