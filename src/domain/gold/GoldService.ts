import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayersStore} from '../../db/players.js';
import {validAssets} from '../energy/EnergyService.js';

export const MAX_COINS = 99999999;
export class GoldError extends Error {}

/** Monotone target synchronization for the earning-only card. Never adds delta. */
export class GoldService {
  constructor(private readonly players: PlayersStore) {}
  private async coins(id: string, platform: LoginPlatform): Promise<{coins:number;sevenSignCoins:number}> {
    let row = await this.players.getById(id);
    if (!row || row.kind !== 'player' || row.platform !== platform) throw new GoldError('PLAYER_NOT_FOUND');
    if (row.assets === undefined) {
      await this.players.initializeAssetsIfMissing(id);
      row = await this.players.getById(id);
    }
    if (!row || row._id !== id || row.kind !== 'player' || row.platform !== platform || !validAssets(row.assets) || row.assets.coins>MAX_COINS)
      throw new GoldError('INTERNAL');
    if(row.rewards!==undefined && (!row.rewards || typeof row.rewards!=='object' || Array.isArray(row.rewards)))throw new GoldError('INTERNAL');
    const sign=row.rewards?.sevenSign as {coins?:unknown}|undefined;
    if(sign!==undefined && (!sign || typeof sign!=='object' || Array.isArray(sign)))throw new GoldError('INTERNAL');
    const sevenSignCoins=sign?.coins;
    if(sevenSignCoins===undefined) {
      const key=sign===undefined?'rewards.sevenSign':'rewards.sevenSign.coins';
      await this.players.updateRewardFieldsIfUnchanged(id,{[key]:undefined},{[key]:sign===undefined?{progress:0,lastDate:'',firstSevenGot:false,coins:0}:0});
      const final=await this.players.getById(id);
      const value=(final?.rewards?.sevenSign as {coins?:unknown}|undefined)?.coins;
      if(!final || !validAssets(final.assets) || typeof value!=='number' || !Number.isSafeInteger(value) || value<0 || value+final.assets.coins>MAX_COINS)throw new GoldError('INTERNAL');
      return {coins:final.assets.coins,sevenSignCoins:value};
    }
    if(typeof sevenSignCoins!=='number'||!Number.isSafeInteger(sevenSignCoins)||sevenSignCoins<0||sevenSignCoins+row.assets.coins>MAX_COINS)throw new GoldError('INTERNAL');
    return {coins:row.assets.coins,sevenSignCoins};
  }
  async sync(id: string, platform: LoginPlatform, balance: number): Promise<{coins: number;sevenSignCoins:number}> {
    const target = Math.min(MAX_COINS, Math.max(0, balance));
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await this.coins(id, platform),{coins,sevenSignCoins}=snapshot;
      const next=Math.max(coins,Math.min(target,MAX_COINS-sevenSignCoins));
      if (next <= coins) return snapshot;
      if (await this.players.updateCoinsIfUnchanged(id, coins, next,sevenSignCoins)) {
        // Read back the actual balance, including any newer concurrently committed target.
        return this.coins(id, platform);
      }
    }
    const snapshot = await this.coins(id, platform);
    if (snapshot.coins >= Math.min(target,MAX_COINS-snapshot.sevenSignCoins)) return snapshot;
    throw new GoldError('INTERNAL');
  }
}
