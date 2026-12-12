import {initialWallet, MAX_COINS} from "../domain/gold/WalletModel.js";
import {rebuildDataTarget} from "../db/RebuildDataTarget.js";
interface LegacySource {
 player:{_id:string;id:string;platform:string;appId:string;createdAt:number;lastLoginAt:number};
 profile:{_id:string;nickName:string;avatarUrl:string;updatedAt:number};
 save:{_id:string;serverSavedAt:number;save:{modules:{user:{gold:number;level:number;levelProgressVersion:string}}}};
}
interface SeedRecord {collection:string;id:string;data:Record<string,unknown>}
/** Offline, one-time input preparation only. Never imported by the login/runtime modules. */
export function prepareAuthorizedWechatSeed(sources:readonly LegacySource[],now:number,expectedAppId:string) {
 if(sources.length!==4 || !Number.isSafeInteger(now) || now<=0 || !expectedAppId)throw Error("SEED_SCOPE_INVALID");
 const targets=rebuildDataTarget("production"),records:SeedRecord[]=[],players:{playerId:string;coins:number;highestClearedLevel:number;currentLevel:number}[]=[];
 const identities=new Set<string>(),oldIds=new Set<string>();
 const sorted=[...sources].sort((a,b)=>a.player._id.localeCompare(b.player._id));
 for(const [i,source] of sorted.entries()) {
  const {player,profile,save}=source,u=save.save.modules.user;
  if(player.platform!=="wechat" || player.appId!==expectedAppId || !/^[a-f0-9]{64}$/.test(player._id) ||
   !player.id || identities.has(player._id) || oldIds.has(player.id) || profile._id!==player.id || save._id!==player.id ||
   typeof profile.nickName!=="string" || !profile.nickName.trim() || typeof profile.avatarUrl!=="string" || !profile.avatarUrl.trim() ||
   !Number.isSafeInteger(u.gold) || u.gold<0 || u.gold>MAX_COINS || !Number.isSafeInteger(u.level) || u.level<1 || u.level>=150 ||
   u.levelProgressVersion!=="rhythm150-20261127" || [player.createdAt,player.lastLoginAt,profile.updatedAt,save.serverSavedAt].some(v=>!Number.isSafeInteger(v)||v<0))throw Error("SEED_SOURCE_REQUIRES_REVIEW");
  identities.add(player._id);oldIds.add(player.id);
  const playerId=String(10000002+i),identityHash=player._id,highestClearedLevel=u.level-1;
  const identity={platform:"wechat",appId:expectedAppId,identityHash};
  const record={_id:"p_"+playerId,kind:"player",playerId,...identity,createdAt:player.createdAt,lastLoginAt:player.lastLoginAt,
   assets:{coins:u.gold,energy:10,energyMax:10,energyRecoverAt:0,tools:{undo:0,refresh:0,hint:0,noAd:0}},wallet:initialWallet(),
   rewards:{sevenSign:{progress:0,lastDate:"",firstSevenGot:false},toolOps:{opIds:[]}},save:{highestClearedLevel,saveUpdatedAt:save.serverSavedAt}};
  records.push({collection:targets.collection,id:record._id,data:record});
  records.push({collection:targets.collection,id:"i_"+identityHash,data:{_id:"i_"+identityHash,kind:"identity",playerId,...identity,createdAt:player.createdAt}});
  records.push({collection:targets.profilesCollection,id:playerId,data:{_id:playerId,nickName:profile.nickName,avatarUrl:profile.avatarUrl,updatedAt:profile.updatedAt}});
  const reachedAt=now;
  records.push({collection:targets.leaderboardCollection,id:playerId,data:{_id:playerId,playerId,platform:"wechat",level:u.level,nickName:profile.nickName,avatarUrl:profile.avatarUrl,reachedAt,scoreUpdatedAt:now,updatedAt:now,
   sortKey:String(1_000_000-u.level).padStart(7,"0")+":"+String(reachedAt).padStart(16,"0")+":"+playerId}});
  players.push({playerId,coins:u.gold,highestClearedLevel,currentLevel:u.level});
 }
 records.push({collection:targets.collection,id:"_player_id_counter",data:{_id:"_player_id_counter",kind:"player-id-counter",value:10000005}});
 return {targets,records,players,totalCoins:players.reduce((n,p)=>n+p.coins,0)};
}
