import {initialPlayerAssets,isNumericPlayerId,REMOVE_FIELD,type PlayerDoc,type PlayersStore} from '../../db/players.js';
import {validAssets} from '../energy/EnergyService.js';
import {MAX_COINS,initialWallet,record,requireWallet,safeCount,validDate} from './WalletModel.js';

/** Run against a frozen legacy collection. The CAS also detects changes to every migration input. */
export function planWalletMigration(row:PlayerDoc) {
  if(row.kind!=='player' || !isNumericPlayerId(row.playerId) || row._id!=='p_'+row.playerId || !['wechat','douyin'].includes(row.platform))
    throw Error('INVALID_PLAYER');
  if(row.wallet!==undefined) {
    requireWallet(row);
    return {status:'already-v2' as const,coins:row.assets.coins};
  }
  const a=row.assets, r=row.rewards, s=r?.sevenSign;
  if(a!==undefined && !record(a) || r!==undefined && !record(r) || s!==undefined && !record(s))throw Error('INVALID_LEGACY_CONTAINER');
  const base=a?.coins===undefined?0:a.coins,sign=s?.coins===undefined?0:s.coins,delta=a?.adminCoinsDelta===undefined?0:a.adminCoinsDelta;
  const target=a?.coinsTarget===undefined?base:a.coinsTarget;
  if(!safeCount(base) || !safeCount(sign) || !safeCount(target) || target<base || typeof delta!=='number' || !Number.isSafeInteger(delta)
      || !Number.isSafeInteger(base+sign))throw Error('INVALID_LEGACY_COINS');
  const earnedCoins=base+sign;
  const coins=earnedCoins+delta;
  if(!safeCount(coins) || coins>MAX_COINS)throw Error('INVALID_LEGACY_BALANCE');
  if(a!==undefined && !validAssets({...a,coins}))throw Error('INVALID_LEGACY_ASSETS');
  if(a?.tools!==undefined && (!record(a.tools) || ['undo','refresh','hint','noAd'].some(key=>{
    const n=(a.tools as Record<string,unknown>)[key];
    return n!==undefined && (!safeCount(n) || n>9999);
  })))throw Error('INVALID_LEGACY_TOOLS');
  if(s!==undefined && (!safeCount(s.progress) || s.progress>7 || typeof s.firstSevenGot!=='boolean' ||
    !(s.lastDate==='' || validDate(s.lastDate))))throw Error('INVALID_LEGACY_SIGN');
  const before:Record<string,unknown>={kind:'player',platform:row.platform,playerId:row.playerId,wallet:undefined,
    assets:a,'rewards.sevenSign':s};
  const patch:Record<string,unknown>={wallet:{...initialWallet(),legacyImport:{handledTarget:target,
    ...(a?.coinsTarget===undefined && (earnedCoins>=MAX_COINS || coins===MAX_COINS)?{capUncertain:true}:{})}}};
  if(a===undefined){before.assets=undefined;patch.assets={...initialPlayerAssets(),coins};}
  else patch['assets.coins']=coins;
  if(s?.coins!==undefined)patch['rewards.sevenSign.coins']=REMOVE_FIELD;
  if(a?.coinsTarget!==undefined)patch['assets.coinsTarget']=REMOVE_FIELD;
  if(a?.adminCoinsDelta!==undefined)patch['assets.adminCoinsDelta']=REMOVE_FIELD;
  return {status:'planned' as const,coins,before,patch};
}
export async function migratePlayerWallet(players:PlayersStore,id:string,dryRun=true) {
  const row=await players.getById(id);
  if(!row || row._id!==id)throw Error('PLAYER_NOT_FOUND');
  const plan=planWalletMigration(row);
  if(plan.status==='already-v2' || dryRun)return {status:plan.status,coins:plan.coins};
  if(!await players.updateRewardFieldsIfUnchanged(id,plan.before,plan.patch))throw Error('WALLET_MIGRATION_CONFLICT');
  return {status:'migrated' as const,coins:plan.coins};
}
