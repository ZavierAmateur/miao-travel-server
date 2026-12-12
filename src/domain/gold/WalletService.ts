import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayerDoc,PlayersStore} from '../../db/players.js';
import {MAX_COINS,record,requireWallet,safeCount,shanghaiDate,validDate,walletSnapshot,type ClientReceipt,type Wallet,type WalletPlayer,type ShopPurchases} from './WalletModel.js';

const catalog:Record<number,{price:number;packId:number}>={6:{price:100,packId:1001},7:{price:300,packId:1002},8:{price:500,packId:1003},9:{price:1000,packId:1004}};
interface Common {seq:number;opId:string}
type Intent= Common & ({kind:'reward'|'spend';source:string;delta:number}|{kind:'purchase';goodsId:number;expectedPrice:number;businessDate:string}
  |{kind:'legacy';legacy:{base:number|null;unsynced:number;coinsTarget?:number}});
export class WalletError extends Error {
  constructor(readonly status:number,readonly code:string,readonly snapshot?:ReturnType<typeof walletSnapshot>){super(code);}
}
const only=(v:object,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
export function parseIntent(raw:unknown):Intent {
  const invalid=()=>{throw new WalletError(400,'REQUEST_INVALID');};
  if(!record(raw))return invalid();
  const {seq,opId,kind}=raw;
  if(!safeCount(seq) || seq===0 || typeof opId!=='string' || opId.length>96 || !opId.startsWith('coin-'+seq+'-') ||
    !/^[a-zA-Z0-9_-]+$/.test(opId.slice(('coin-'+seq+'-').length)))return invalid();
  const common=['seq','opId','kind'];
  if(kind==='reward' || kind==='spend'){
    const {source,delta}=raw;
    if(!only(raw,[...common,'source','delta']) || typeof source!=='string' || typeof delta!=='number' || !Number.isSafeInteger(delta) ||
      (kind==='reward' ? delta<=0 || !['gameplay','bonus','ad','reward','gm'].includes(source) : delta>=0 || !['spend','gm'].includes(source)))return invalid();
    return {seq,opId,kind,source,delta};
  }
  if(kind==='purchase'){
    const {goodsId,expectedPrice,businessDate}=raw;
    if(!only(raw,[...common,'goodsId','expectedPrice','businessDate']) || !safeCount(goodsId) || !catalog[goodsId] || !safeCount(expectedPrice) || !validDate(businessDate))return invalid();
    return {seq,opId,kind,goodsId,expectedPrice,businessDate};
  }
  if(kind==='legacy'){
    const l=raw.legacy;
    if(seq!==1 || opId!=='coin-1-legacy-v1' || !only(raw,[...common,'legacy']) || !record(l) || !only(l,['base','unsynced','coinsTarget'])
      || !(l.base===null || safeCount(l.base)) || !safeCount(l.unsynced) ||
      (l.coinsTarget!==undefined && (!safeCount(l.coinsTarget) || l.base===null || l.coinsTarget<l.base)) ||
      !Number.isSafeInteger((l.coinsTarget??l.base??0)+l.unsynced))return invalid();
    return {seq,opId,kind,legacy:{base:l.base,unsynced:l.unsynced,...(l.coinsTarget!==undefined?{coinsTarget:l.coinsTarget}:{})}};
  }
  return invalid();
}
function fingerprint(i:Intent){
  if(i.kind==='purchase')return JSON.stringify([i.kind,i.goodsId,i.expectedPrice,i.businessDate]);
  if(i.kind==='legacy')return JSON.stringify([i.kind,i.legacy.base,i.legacy.unsynced,i.legacy.coinsTarget??null]);
  return JSON.stringify([i.kind,i.source,i.delta]);
}
interface Change {
  delta:number;clipReward?:boolean;before?:Record<string,unknown>;patch?:Record<string,unknown>;
  client?:{receipt:ClientReceipt;imported:boolean};
}
export class WalletService {
  constructor(private readonly players:PlayersStore,private readonly now:()=>number=Date.now){}
  /** One CAS for the balance, business conditions, inventory/qualification and client receipt. */
  async change(row:PlayerDoc,change:Change) {
    requireWallet(row);
    const {wallet:w,assets}=row,{delta,client}=change;
    if(!Number.isSafeInteger(delta))throw Error('WALLET_DELTA_INVALID');
    const actual=change.clipReward && delta>0?Math.min(MAX_COINS-assets.coins,delta):delta;
    const coins=assets.coins+actual;
    if(!safeCount(coins) || coins>MAX_COINS || !safeCount(w.revision+1))throw Error('WALLET_OUT_OF_RANGE');
    const revision=w.revision+1;
    const wallet:Wallet={...w,revision};
    if(client){
      wallet.clientSeq=client.receipt.seq;
      wallet.lastClientReceipt={...client.receipt,actualDelta:actual,before:assets.coins,after:coins,revision};
      if(client.imported)wallet.legacyImport={imported:true};
    }
    const before={...change.before,kind:'player',platform:row.platform,playerId:row.playerId,'assets.coins':assets.coins,
      'wallet.version':2,'wallet.revision':w.revision,'wallet.clientSeq':w.clientSeq};
    const patch={...change.patch,'assets.coins':coins,wallet};
    if(!await this.players.updateRewardFieldsIfUnchanged(row._id,before,patch))return undefined;
    return {coins,wallet};
  }
  async apply(id:string,platform:LoginPlatform,i:Intent){
    for(let attempt=0;attempt<6;attempt++){
      const row=await this.players.getById(id);
      if(!row || row.platform!==platform)throw new WalletError(404,'PLAYER_NOT_FOUND');
      if(row.kind!=='player' || row._id!==id || 'p_'+row.playerId!==id)throw Error('PLAYER_INVALID');
      requireWallet(row);
      const now=this.now(),snapshot=walletSnapshot(row,now),w=row.wallet,fp=fingerprint(i);
      if(i.seq===w.clientSeq && i.opId===w.lastClientReceipt?.opId && fp===w.lastClientReceipt.fingerprint)return snapshot;
      if(i.seq!==w.clientSeq+1)throw new WalletError(409,'WALLET_SEQUENCE_CONFLICT',snapshot);
      const plan=this.plan(row,i,now);
      const receipt:ClientReceipt={seq:i.seq,opId:i.opId,kind:i.kind,fingerprint:fp,outcome:plan.error?'rejected':'applied',
        requestedDelta:plan.requested,actualDelta:0,before:row.assets.coins,after:row.assets.coins,revision:0,createdAt:now,
        ...(plan.error?{error:plan.error}:{}),...(plan.purchase?{purchase:plan.purchase}:{})};
      const next=await this.change(row,{delta:plan.error?0:plan.requested,clipReward:true,
        ...(i.kind==='purchase'?{before:{shopPurchases:row.shopPurchases}}:{}),...(plan.shop?{patch:{shopPurchases:plan.shop}}:{}),
        client:{receipt,imported:i.kind==='legacy'}});
      if(next)return walletSnapshot({...row,assets:{...row.assets,coins:next.coins},wallet:next.wallet,
        ...(plan.shop?{shopPurchases:plan.shop}:{})},now);
    }
    throw Error('WALLET_BUSY');
  }
  private plan(row:WalletPlayer,i:Intent,now:number):{requested:number;error?:string;shop?:ShopPurchases;purchase?:ClientReceipt['purchase']} {
    if(i.kind==='legacy'){
      const l=row.wallet.legacyImport,b=i.legacy.coinsTarget??i.legacy.base;
      if(!l || !('handledTarget' in l) || (b!==null && (b>l.handledTarget || l.capUncertain && i.legacy.unsynced>0)))
        throw new WalletError(409,'WALLET_LEGACY_REVIEW_REQUIRED',walletSnapshot(row,now));
      return {requested:b===null?i.legacy.unsynced:Math.max(0,b+i.legacy.unsynced-l.handledTarget)};
    }
    if(i.kind!=='purchase')return {requested:i.delta,...(row.assets.coins+i.delta<0?{error:'INSUFFICIENT_COINS'}:{})};
    const {price,packId}=catalog[i.goodsId]!,date=shanghaiDate(now),requested=-price;
    if(i.businessDate!==date)return {requested,error:'BUSINESS_DATE_CHANGED'};
    if(i.expectedPrice!==price)return {requested,error:'SHOP_PRICE_CHANGED'};
    const counts=row.shopPurchases?.date===date?row.shopPurchases.counts:{};
    if(counts[i.goodsId])return {requested,error:'SHOP_DAILY_LIMIT'};
    if(row.assets.coins<price)return {requested,error:'INSUFFICIENT_COINS'};
    return {requested,shop:{date,counts:{...counts,[i.goodsId]:1}},purchase:{goodsId:i.goodsId,packId,count:1,price,businessDate:date}};
  }
}
