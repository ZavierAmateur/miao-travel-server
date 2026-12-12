import type {PlayerAssets, PlayerDoc} from '../../db/players.js';

export const MAX_COINS=99_999_999;
export const safeCount=(v:unknown):v is number=>typeof v==='number' && Number.isSafeInteger(v) && v>=0;
export const record=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v);
export const shanghaiDate=(ms:number)=>new Date(ms+8*3600000).toISOString().slice(0,10);
export const validDate=(v:unknown):v is string=>typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;

export interface Purchase {goodsId:number;packId:number;count:1;price:number;businessDate:string}
export interface ClientReceipt {
  seq:number;opId:string;kind:'reward'|'spend'|'purchase'|'legacy';fingerprint:string;outcome:'applied'|'rejected';
  requestedDelta:number;actualDelta:number;before:number;after:number;revision:number;createdAt:number;error?:string;purchase?:Purchase;
}
export interface Wallet {
  version:2;revision:number;clientSeq:number;lastClientReceipt:ClientReceipt|null;
  legacyImport?:{handledTarget:number;capUncertain?:boolean}|{imported:true};
}
export interface ShopPurchases {date:string;counts:Record<string,number>}
export const initialWallet=():Wallet=>({version:2,revision:0,clientSeq:0,lastClientReceipt:null});
export type WalletPlayer=PlayerDoc & {assets:PlayerAssets;wallet:Wallet;shopPurchases?:ShopPurchases};

export function allowInitialAssets(row:PlayerDoc) {
  const w=row.wallet;
  if(!record(w) || w.version!==2 || w.revision!==0 || w.clientSeq!==0 || w.lastClientReceipt!==null || w.legacyImport!==undefined)
    throw Error('WALLET_ASSETS_REQUIRE_REVIEW');
}

export function requireWallet(row:PlayerDoc):asserts row is WalletPlayer {
  const w=row.wallet,a=row.assets,s=row.shopPurchases,sign=row.rewards?.sevenSign;
  if (!record(a) || !safeCount(a.coins) || a.coins>MAX_COINS || 'adminCoinsDelta' in a || 'coinsTarget' in a ||
      (row.rewards!==undefined && !record(row.rewards)) || (sign!==undefined && (!record(sign) || 'coins' in sign)) ||
      !record(w) || w.version!==2 || !safeCount(w.revision) || !safeCount(w.clientSeq) || w.clientSeq>w.revision)
    throw Error('WALLET_INVALID_OR_UNMIGRATED');
  const r=w.lastClientReceipt;
  if (w.clientSeq===0 ? r!==null : !record(r) || r.seq!==w.clientSeq || !safeCount(r.revision) || r.revision>w.revision ||
       typeof r.opId!=='string' || typeof r.fingerprint!=='string' || !['applied','rejected'].includes(String(r.outcome)) ||
       !safeCount(r.before) || !safeCount(r.after) || r.after>MAX_COINS || r.before>MAX_COINS || r.actualDelta!==r.after-r.before)
    throw Error('WALLET_RECEIPT_INVALID');
  const l=w.legacyImport;
  if(l!==undefined && (!record(l) || !(l.imported===true || safeCount(l.handledTarget) && (l.capUncertain===undefined || l.capUncertain===true))))
    throw Error('WALLET_IMPORT_INVALID');
  if(s!==undefined && (!record(s) || !validDate(s.date) || !record(s.counts) ||
      Object.entries(s.counts).some(([k,v])=>!['6','7','8','9'].includes(k) || (v!==0 && v!==1))))
    throw Error('SHOP_STATE_INVALID');
}
export function walletSnapshot(row:PlayerDoc, now:number) {
  requireWallet(row);
  const {wallet:w,assets:a}=row,date=shanghaiDate(now);
  return {coinProtocol:2 as const,coins:a.coins,walletRevision:w.revision,clientSeq:w.clientSeq,lastClientReceipt:w.lastClientReceipt,
    ...(w.clientSeq===0 && w.legacyImport && 'handledTarget' in w.legacyImport ? {legacyImport:{available:true as const}} : {}),
    shopPurchases:row.shopPurchases?.date===date?row.shopPurchases:{date,counts:{} as Record<string,number>}};
}
