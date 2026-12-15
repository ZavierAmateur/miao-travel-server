import {allowInitialAssets,requireWallet} from '../gold/WalletModel.js';
import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayerAdEnergy,PlayerAssets,PlayerDoc,PlayersStore} from '../../db/players.js';
import {EnergyError,energyFields,recover,validAssets} from './EnergyService.js';
/** Fixed reward configuration; independent of daily statistics. */
export const AD_ENERGY_REWARD = 3;
export const AD_ENERGY_WINDOW = 32;
export function validAdEnergy(value: unknown): value is PlayerAdEnergy {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const v = value as PlayerAdEnergy;
    return /^\d{4}-\d{2}-\d{2}$/.test(v.date) && Number.isSafeInteger(v.count) && v.count >= 0
        && Array.isArray(v.claimIds) && v.claimIds.length <= AD_ENERGY_WINDOW
        && v.claimIds.every(id => typeof id === 'string' && /^[0-9a-zA-Z-]{8,64}$/.test(id));
}
export class AdEnergyService {
    constructor(private players: PlayersStore, private now: () => number = Date.now, private reward = AD_ENERGY_REWARD) {
        if (!Number.isSafeInteger(reward) || reward <= 0) throw new Error('AD_ENERGY_CONFIG_INVALID');
    }
    private async player(id: string, platform: LoginPlatform): Promise<PlayerDoc & {assets: PlayerAssets}> {
        let row = await this.players.getById(id);
        if (!row || row.platform !== platform) throw new EnergyError('PLAYER_NOT_FOUND');
        if (row._id !== id || row.kind !== 'player') throw new EnergyError('INTERNAL');
        if (row.assets === undefined) {
            allowInitialAssets(row);
            await this.players.initializeAssetsIfMissing(id);
            row = await this.players.getById(id);
        }
        if (!row || row._id !== id || row.platform !== platform || !validAssets(row.assets)
            || (row.rewards !== undefined && (!row.rewards || typeof row.rewards !== 'object' || Array.isArray(row.rewards)))
            || (row.rewards?.adEnergy !== undefined && !validAdEnergy(row.rewards.adEnergy))) throw new EnergyError('INTERNAL');
        requireWallet(row);
        return row;
    }
    async claim(id: string, platform: LoginPlatform, claimId: string) {
        const now = this.now(), date = new Date(now + 8 * 3600000).toISOString().slice(0,10);
        const reply = (assets: PlayerAssets, state?: PlayerAdEnergy) => ({...energyFields(assets), adEnergyCount: state?.date === date ? state.count : 0, adEnergyLimit: -1});
        for (let attempt = 0; attempt < 3; attempt++) {
            const row = await this.player(id, platform), before = row.rewards?.adEnergy as PlayerAdEnergy | undefined;
            const assets = recover(row.assets, now);
            if (before?.claimIds.includes(claimId)) return reply(assets, before);
            const count = (before?.date === date ? before.count : 0) + 1;
            if (!Number.isSafeInteger(count)) throw new EnergyError('INTERNAL');
            const energy = Math.min(assets.energyMax, assets.energy + this.reward);
            const next = {...assets, energy, energyRecoverAt: energy === assets.energyMax ? 0 : assets.energyRecoverAt};
            if (assets.energy < assets.energyMax && energy === assets.energyMax) next.energyFullAt = now;
            const reward = {date, count, claimIds: [...(before?.claimIds ?? []), claimId].slice(-AD_ENERGY_WINDOW)};
            if (await this.players.updateAdEnergyIfUnchanged(id, row.assets, before, next, reward)) return reply(next, reward);
        }
        const final = await this.player(id, platform), state = final.rewards?.adEnergy as PlayerAdEnergy | undefined;
        if (state?.claimIds.includes(claimId)) return reply(recover(final.assets, now), state);
        throw new EnergyError('INTERNAL');
    }
}
