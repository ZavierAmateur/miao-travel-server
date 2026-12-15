import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import {energyFullPatch, type PlayerAssets, type PlayerDoc, type PlayersStore, type PlayerTools} from '../../db/players.js';
import {EnergyError, adminAssetFields, energyFields, recover, validAssets} from '../energy/EnergyService.js';
import {allowInitialAssets,requireWallet,walletSnapshot,shanghaiDate} from '../gold/WalletModel.js';
import {validSave} from '../progress/ProgressService.js';
import {WalletService} from '../gold/WalletService.js';

export const TOOL_KEYS = ['undo','refresh','hint','noAd'] as const;
const emptyTools=():PlayerTools=>({undo:0,refresh:0,hint:0,noAd:0});
export interface SevenSign {progress:number;lastDate:string;firstSevenGot:boolean;}
export interface AssetReward {type:number;id:number;count:number;}
type RewardPlayer = PlayerDoc & {assets:PlayerAssets & {tools:PlayerTools};rewards:{sevenSign:SevenSign;toolOps:{opIds:string[]};[key:string]:unknown}};
export class RewardError extends Error {}

/** Business claim handlers share this inventory function; each owns its eligibility CAS. */
export function grantTools(tools:PlayerTools, delta:Partial<PlayerTools>):PlayerTools {
 const next={...tools};for(const key of TOOL_KEYS)next[key]=Math.min(9999,Math.max(0,next[key]+(delta[key]??0)));return next;
}
export class RewardAssetsService {
 private readonly wallet:WalletService;
 constructor(private readonly players:PlayersStore,private readonly now:()=>number=Date.now){this.wallet=new WalletService(players,now);}
 async player(id:string,platform:LoginPlatform):Promise<RewardPlayer> {
  for(let attempt=0;attempt<3;attempt++) {
   let row=await this.players.getById(id);
   if(!row || row.platform!==platform)throw new RewardError('PLAYER_NOT_FOUND');
   if(row._id!==id || row.kind!=='player')throw new RewardError('INTERNAL');
   if(row.assets===undefined){allowInitialAssets(row);await this.players.initializeAssetsIfMissing(id);row=await this.players.getById(id);}
   if(!row || row._id!==id || row.kind!=='player' || row.platform!==platform || !validAssets(row.assets))throw new RewardError('INTERNAL');
   const {before,patch}=this.prepare(row);
   if(!Object.keys(patch).length)return row as RewardPlayer;
   await this.players.updateRewardFieldsIfUnchanged(id,before,patch);
  }
  throw new RewardError('INTERNAL');
 }
 private prepare(row:PlayerDoc) {
   requireWallet(row);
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
   if(seven===undefined)init('rewards.sevenSign',undefined,{progress:0,lastDate:'',firstSevenGot:false});
   else {
    if(!seven || typeof seven!=='object' || !Number.isInteger(seven.progress)||seven.progress!<0||seven.progress!>7 || typeof seven.lastDate!=='string' || typeof seven.firstSevenGot!=='boolean')throw new RewardError('INTERNAL');
   }
   const ops=rewards?.toolOps as {opIds?:unknown}|undefined;
   init('rewards.toolOps',ops,{opIds:[]});
   if(ops!==undefined && (!ops || !Array.isArray(ops.opIds)||ops.opIds.length>32||ops.opIds.some(v=>typeof v!=='string')))throw new RewardError('INTERNAL');
   return {before,patch};
 }
 private state(row:RewardPlayer,now:number) {
  const s=row.rewards.sevenSign,date=shanghaiDate(now),todayState=s.lastDate===date?1:0;
  return {progress:!todayState && s.progress>=7?0:s.progress,todayState,firstSevenGot:s.firstSevenGot,date};
 }
 private tools(row:RewardPlayer){return {tools:row.assets.tools,toolOps:row.rewards.toolOps.opIds};}
 private snapshot(row:RewardPlayer,a:PlayerAssets,now:number) {
  return ({...walletSnapshot(row,now),...energyFields(a),
   ...this.tools(row),sevenSign:this.state(row,now),
   ...(validSave(row.save)?{highestClearedLevel:row.save.highestClearedLevel,...(row.save.progressRevision?{progressRevision:row.save.progressRevision}:{})}:{})});
 }
 /** Pure projection of the authenticated row. Only the normal GET may migrate or write. */
 loginSnapshot(row:PlayerDoc,now:number) {
  try {
   if(!validAssets(row.assets) || Object.keys(this.prepare(row).patch).length) return;
   const a=recover(row.assets,now);
   if(a.energy!==row.assets.energy) return;
   return this.snapshot(row as RewardPlayer,a,now);
  } catch {
   // Incomplete or damaged wallet data must not block authentication.
   return;
  }
 }
 async read(id:string,platform:LoginPlatform) {
  const now=this.now();
  for(let attempt=0;attempt<3;attempt++) {
   // Validate ownership and document kind before initialization or recovery can write.
   const row=await this.player(id,platform),a=recover(row.assets,now);
   // Preserve card3's read semantics: schedule normalization alone is response-only.
   if(a.energy===row.assets.energy || await this.players.updateEnergyIfUnchanged(id,row.assets,a))return this.snapshot(row,a,now);
  }
  const final=await this.player(id,platform),a=recover(final.assets,now);
  if(a.energy===final.assets.energy)return this.snapshot(final,a,now);
  throw new RewardError('INTERNAL');
 }
 private signResponse(row:RewardPlayer,now:number,rewards:AssetReward[]) {
  const state=this.state(row,now),a=recover(row.assets,now);
  return {sevenSignProgress:state.progress,sevenSignTodayState:state.todayState,firstSevenGot:state.firstSevenGot,date:state.date,
   rewards,...walletSnapshot(row,now),...energyFields(a),...this.tools(row)};
 }
 async claimSeven(id:string,platform:LoginPlatform,businessDate:string) {
  for(let attempt=0;attempt<3;attempt++) {
   const row=await this.player(id,platform),now=this.now(),state=this.state(row,now);
   if(businessDate!==state.date)return {already:true,state:{...this.signResponse(row,now,[]),code:'BUSINESS_DATE_CHANGED'}};
   if(state.todayState)return {already:true,state:this.signResponse(row,now,[])};
   const day=state.progress+1,first=day===7&&!state.firstSevenGot;
   const rewards:AssetReward[]=day===1?[{type:1,id:1,count:100}]:day===2?[{type:1,id:2,count:3}]:day===3?[{type:2,id:21,count:1}]:day<=5?[{type:2,id:22,count:1}]:day===6?[{type:1,id:1,count:200}]:[{type:2,id:21,count:1},{type:2,id:22,count:1}];
   const a=recover(row.assets,now),s=row.rewards.sevenSign;
   const earnedCoins=rewards.filter(r=>r.type===1&&r.id===1).reduce((n,r)=>n+r.count,0);
   const nextSign={progress:Math.min(7,day),lastDate:state.date,firstSevenGot:s.firstSevenGot||first};
   const nextAssets={...a};const energyReward=rewards.find(r=>r.type===1&&r.id===2);
   if(energyReward && a.energy<a.energyMax){
    nextAssets.energy=Math.min(a.energyMax,a.energy+energyReward.count);
    if(nextAssets.energy===a.energyMax){
     nextAssets.energyRecoverAt=0;
     nextAssets.energyFullAt=now;
    }
   }
   const delta:Partial<PlayerTools>={};for(const r of rewards)if(r.type===2)delta[r.id===21?'undo':'refresh']=r.count;
   nextAssets.tools=grantTools(a.tools!,delta);
   const before:Record<string,unknown>={'assets.coins':a.coins,'assets.adminRevision':a.adminRevision,'assets.energy':row.assets.energy,'assets.energyRecoverAt':row.assets.energyRecoverAt,'rewards.sevenSign':s,'rewards.toolOps':row.rewards.toolOps};
   for(const key of TOOL_KEYS)before['assets.tools.'+key]=row.assets.tools[key];
   const patch:Record<string,unknown>={'rewards.sevenSign':nextSign,...energyFullPatch(row.assets,nextAssets)};
   if(nextAssets.energy!==row.assets.energy)patch['assets.energy']=nextAssets.energy;
   if(nextAssets.energyRecoverAt!==row.assets.energyRecoverAt)patch['assets.energyRecoverAt']=nextAssets.energyRecoverAt;
   for(const key of TOOL_KEYS)if(nextAssets.tools[key]!==row.assets.tools[key])patch['assets.tools.'+key]=nextAssets.tools[key];
   const next=await this.wallet.change(row,{delta:earnedCoins,clipReward:true,before,patch});
   if(next){
    const granted=rewards.map(r=>r.type===1&&r.id===1?{...r,count:next.coins-a.coins}:r).filter(r=>r.count>0);
    return {already:false,state:this.signResponse({...row,wallet:next.wallet,assets:{...nextAssets,coins:next.coins} as RewardPlayer['assets'],rewards:{...row.rewards,sevenSign:nextSign}},now,granted)};
   }
  }
  const row=await this.player(id,platform),now=this.now();if(businessDate!==shanghaiDate(now))return {already:true,state:{...this.signResponse(row,now,[]),code:'BUSINESS_DATE_CHANGED'}};if(this.state(row,now).todayState)return {already:true,state:this.signResponse(row,now,[])};
  throw new RewardError('INTERNAL');
 }
 async applyTools(id:string,platform:LoginPlatform,opId:string,delta:Partial<PlayerTools>) {
  for(let attempt=0;attempt<3;attempt++) {
   const row=await this.player(id,platform);if(row.rewards.toolOps.opIds.includes(opId))return {...this.tools(row),...adminAssetFields(row.assets)};
   const tools=grantTools(row.assets.tools,delta),opIds=[...row.rewards.toolOps.opIds,opId].slice(-32);
   const before:Record<string,unknown>={'rewards.toolOps':row.rewards.toolOps,'assets.adminRevision':row.assets.adminRevision};
   for(const key of TOOL_KEYS)before['assets.tools.'+key]=row.assets.tools[key];
   const patch:Record<string,unknown>={'rewards.toolOps':{opIds}};
   for(const key of TOOL_KEYS)patch['assets.tools.'+key]=tools[key];
   if(await this.players.updateRewardFieldsIfUnchanged(id,before,patch))return {tools,toolOps:opIds,...adminAssetFields(row.assets)};
  }
  const row=await this.player(id,platform);if(row.rewards.toolOps.opIds.includes(opId))return {...this.tools(row),...adminAssetFields(row.assets)};
  throw new RewardError('INTERNAL');
 }
}
export function isRewardNotFound(error:unknown):boolean {return error instanceof RewardError && error.message==='PLAYER_NOT_FOUND' || error instanceof EnergyError && error.code==='PLAYER_NOT_FOUND';}
