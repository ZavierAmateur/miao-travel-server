import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayerAssets, PlayerDoc, PlayersStore, PlayerTools} from '../../db/players.js';
import {EnergyError, recover, validAssets} from '../energy/EnergyService.js';

export const TOOL_KEYS = ['undo','refresh','hint','noAd'] as const;
const MAX_COINS=99999999;
const emptyTools=():PlayerTools=>({undo:0,refresh:0,hint:0,noAd:0});
export interface SevenSign {progress:number;lastDate:string;firstSevenGot:boolean;coins:number;}
export interface AssetReward {type:number;id:number;count:number;}
type RewardPlayer = PlayerDoc & {assets:PlayerAssets & {tools:PlayerTools};rewards:{sevenSign:SevenSign;toolOps:{opIds:string[]};[key:string]:unknown}};
export class RewardError extends Error {}
export function shanghaiDate(now:number):string {return new Date(now+8*3600000).toISOString().slice(0,10);}
/** Business claim handlers share this inventory function; each owns its eligibility CAS. */
export function grantTools(tools:PlayerTools, delta:Partial<PlayerTools>):PlayerTools {
 const next={...tools};for(const key of TOOL_KEYS)next[key]=Math.min(9999,Math.max(0,next[key]+(delta[key]??0)));return next;
}
export class RewardAssetsService {
 constructor(private readonly players:PlayersStore,private readonly now:()=>number=Date.now){}
 async player(id:string,platform:LoginPlatform):Promise<RewardPlayer> {
  for(let attempt=0;attempt<3;attempt++) {
   let row=await this.players.getById(id);
   if(!row || row.platform!==platform)throw new RewardError('PLAYER_NOT_FOUND');
   if(row._id!==id || row.kind!=='player')throw new RewardError('INTERNAL');
   if(row.assets===undefined){await this.players.initializeAssetsIfMissing(id);row=await this.players.getById(id);}
   if(!row || row._id!==id || row.kind!=='player' || row.platform!==platform || !validAssets(row.assets) || row.assets.coins>MAX_COINS)throw new RewardError('INTERNAL');
   const a=row.assets,rewards=row.rewards;
   if(rewards!==undefined && (!rewards || typeof rewards!=='object' || Array.isArray(rewards)))throw new RewardError('INTERNAL');
   const before:Record<string,unknown>={},patch:Record<string,unknown>={};
   const init=(key:string,value:unknown,fallback:unknown)=>{if(value===undefined){before[key]=undefined;patch[key]=fallback;}};
   if(a.tools===undefined)init('assets.tools',undefined,emptyTools());
   else {
    if(!a.tools || typeof a.tools!=='object' || Array.isArray(a.tools))throw new RewardError('INTERNAL');
    for(const key of TOOL_KEYS) {const value=a.tools[key];init('assets.tools.'+key,value,0);if(value!==undefined && (!Number.isSafeInteger(value)||value<0||value>9999))throw new RewardError('INTERNAL');}
   }
   const seven=rewards?.sevenSign as Partial<SevenSign>|undefined;
   if(seven===undefined)init('rewards.sevenSign',undefined,{progress:0,lastDate:'',firstSevenGot:false,coins:0});
   else {
    if(!seven || typeof seven!=='object' || !Number.isInteger(seven.progress)||seven.progress!<0||seven.progress!>7 || typeof seven.lastDate!=='string' || typeof seven.firstSevenGot!=='boolean')throw new RewardError('INTERNAL');
    init('rewards.sevenSign.coins',seven.coins,0);
    if(seven.coins!==undefined && (!Number.isSafeInteger(seven.coins)||seven.coins<0||seven.coins+a.coins>MAX_COINS))throw new RewardError('INTERNAL');
   }
   const ops=rewards?.toolOps as {opIds?:unknown}|undefined;
   init('rewards.toolOps',ops,{opIds:[]});
   if(ops!==undefined && (!ops || !Array.isArray(ops.opIds)||ops.opIds.length>32||ops.opIds.some(v=>typeof v!=='string')))throw new RewardError('INTERNAL');
   if(!Object.keys(patch).length)return row as RewardPlayer;
   if(await this.players.updateRewardFieldsIfUnchanged(id,before,patch)) {
    // Reread after initialization so subsequent snapshots include concurrent operations.
    const final=await this.players.getById(id);
    if(final)return this.validateInitialized(final,id,platform);
   }
  }
  throw new RewardError('INTERNAL');
 }
 private validateInitialized(row:PlayerDoc,id:string,platform:LoginPlatform):RewardPlayer {
  if(row._id!==id || row.kind!=='player' || row.platform!==platform || !validAssets(row.assets))throw new RewardError('INTERNAL');
  return row as RewardPlayer;
 }
 private state(row:RewardPlayer,now:number) {
  const s=row.rewards.sevenSign,date=shanghaiDate(now),todayState=s.lastDate===date?1:0;
  return {progress:!todayState && s.progress>=7?0:s.progress,todayState,firstSevenGot:s.firstSevenGot,date};
 }
 private tools(row:RewardPlayer){return {tools:row.assets.tools,toolOps:row.rewards.toolOps.opIds};}
 async read(id:string,platform:LoginPlatform) {
  const now=this.now();
  const snapshot=(row:RewardPlayer,a:PlayerAssets)=>({coins:a.coins,energy:a.energy,energyMax:a.energyMax,energyRecoverAt:a.energyRecoverAt,
   sevenSignCoins:row.rewards.sevenSign.coins,...this.tools(row),sevenSign:this.state(row,now)});
  for(let attempt=0;attempt<3;attempt++) {
   // Validate ownership and document kind before initialization or recovery can write.
   const row=await this.player(id,platform),a=recover(row.assets,now);
   // Preserve card3's read semantics: schedule normalization alone is response-only.
   if(a.energy===row.assets.energy || await this.players.updateEnergyIfUnchanged(id,row.assets,a))return snapshot(row,a);
  }
  const final=await this.player(id,platform),a=recover(final.assets,now);
  if(a.energy===final.assets.energy)return snapshot(final,a);
  throw new RewardError('INTERNAL');
 }
 private signResponse(row:RewardPlayer,now:number,rewards:AssetReward[]) {
  const state=this.state(row,now),a=recover(row.assets,now);
  return {sevenSignProgress:state.progress,sevenSignTodayState:state.todayState,firstSevenGot:state.firstSevenGot,date:state.date,
   rewards,sevenSignCoins:row.rewards.sevenSign.coins,energy:a.energy,energyMax:a.energyMax,energyRecoverAt:a.energyRecoverAt,...this.tools(row)};
 }
 async claimSeven(id:string,platform:LoginPlatform) {
  const now=this.now();
  for(let attempt=0;attempt<3;attempt++) {
   const row=await this.player(id,platform),state=this.state(row,now);
   if(state.todayState)return {already:true,state:this.signResponse(row,now,[])};
   const day=state.progress+1,first=day===7&&!state.firstSevenGot;
   const rewards:AssetReward[]=day===1?[{type:1,id:1,count:100}]:day===2?[{type:1,id:2,count:3}]:day===3?[{type:2,id:21,count:1}]:day<=5?[{type:2,id:22,count:1}]:day===6?[{type:1,id:1,count:200}]:[{type:2,id:21,count:1},{type:2,id:22,count:1}];
   const a=recover(row.assets,now),s=row.rewards.sevenSign;
   const nextSign={progress:Math.min(7,day),lastDate:state.date,firstSevenGot:s.firstSevenGot||first,coins:Math.min(MAX_COINS-a.coins,s.coins+rewards.filter(r=>r.type===1&&r.id===1).reduce((n,r)=>n+r.count,0))};
   const nextAssets={...a};const energyReward=rewards.find(r=>r.type===1&&r.id===2);
   if(energyReward){nextAssets.energy=Math.min(a.energyMax,a.energy+energyReward.count);if(nextAssets.energy===a.energyMax)nextAssets.energyRecoverAt=0;}
   const delta:Partial<PlayerTools>={};for(const r of rewards)if(r.type===2)delta[r.id===21?'undo':'refresh']=r.count;
   nextAssets.tools=grantTools(a.tools!,delta);
   const before:Record<string,unknown>={'assets.coins':a.coins,'assets.energy':row.assets.energy,'assets.energyRecoverAt':row.assets.energyRecoverAt,'rewards.sevenSign':s,'rewards.toolOps':row.rewards.toolOps};
   for(const key of TOOL_KEYS)before['assets.tools.'+key]=row.assets.tools[key];
   const patch:Record<string,unknown>={'rewards.sevenSign':nextSign};
   if(nextAssets.energy!==row.assets.energy)patch['assets.energy']=nextAssets.energy;
   if(nextAssets.energyRecoverAt!==row.assets.energyRecoverAt)patch['assets.energyRecoverAt']=nextAssets.energyRecoverAt;
   for(const key of TOOL_KEYS)if(nextAssets.tools[key]!==row.assets.tools[key])patch['assets.tools.'+key]=nextAssets.tools[key];
   if(await this.players.updateRewardFieldsIfUnchanged(id,before,patch))return {already:false,state:this.signResponse({...row,assets:nextAssets as RewardPlayer['assets'],rewards:{...row.rewards,sevenSign:nextSign}},now,rewards)};
  }
  const row=await this.player(id,platform);if(this.state(row,now).todayState)return {already:true,state:this.signResponse(row,now,[])};
  throw new RewardError('INTERNAL');
 }
 async applyTools(id:string,platform:LoginPlatform,opId:string,delta:Partial<PlayerTools>) {
  for(let attempt=0;attempt<3;attempt++) {
   const row=await this.player(id,platform);if(row.rewards.toolOps.opIds.includes(opId))return this.tools(row);
   const tools=grantTools(row.assets.tools,delta),opIds=[...row.rewards.toolOps.opIds,opId].slice(-32);
   const before:Record<string,unknown>={'rewards.toolOps':row.rewards.toolOps};
   for(const key of TOOL_KEYS)before['assets.tools.'+key]=row.assets.tools[key];
   const patch:Record<string,unknown>={'rewards.toolOps':{opIds}};
   for(const key of TOOL_KEYS)patch['assets.tools.'+key]=tools[key];
   if(await this.players.updateRewardFieldsIfUnchanged(id,before,patch))return {tools,toolOps:opIds};
  }
  const row=await this.player(id,platform);if(row.rewards.toolOps.opIds.includes(opId))return this.tools(row);
  throw new RewardError('INTERNAL');
 }
}
export function isRewardNotFound(error:unknown):boolean {return error instanceof RewardError && error.message==='PLAYER_NOT_FOUND' || error instanceof EnergyError && error.code==='PLAYER_NOT_FOUND';}
