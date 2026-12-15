import {allowInitialAssets,requireWallet} from '../gold/WalletModel.js';
import type { LoginPlatform } from '../../auth/IdentityProvider.js';
import { RUN_RECEIPT_LIMIT, initialPlayerAssets, type PlayerAssets, type PlayerDoc, type PlayersStore } from '../../db/players.js';
export const ENERGY_INTERVAL = 300000;
export class EnergyError extends Error {
    constructor(public readonly code: string, public readonly assets?: PlayerAssets) { super(code); }
}
export function validAssets(value: unknown): value is PlayerAssets {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const a = value as PlayerAssets;
    return Number.isSafeInteger(a.coins) && a.coins >= 0 && a.energyMax === 10 && Number.isSafeInteger(a.energy) && a.energy >= 0 && a.energy <= 10 && Number.isSafeInteger(a.energyRecoverAt) && (a.energyRecoverAt >= 0 || a.energy < 10)
        && (a.runSeq === undefined || Number.isSafeInteger(a.runSeq) && a.runSeq >= 0)
        && (a.adminRevision === undefined || Number.isSafeInteger(a.adminRevision) && a.adminRevision >= 0);
}
export function recover(a: PlayerAssets, now: number): PlayerAssets {
    if (a.energy >= a.energyMax)
        return { ...a, energy: a.energyMax, energyRecoverAt: 0 };
    if (a.energyRecoverAt <= 0)
        return { ...a, energyRecoverAt: now + ENERGY_INTERVAL };
    if (now < a.energyRecoverAt)
        return { ...a };
    const gained = 1 + Math.floor((now - a.energyRecoverAt) / ENERGY_INTERVAL), energy = Math.min(a.energyMax, a.energy + gained);
    return { ...a, energy, energyRecoverAt: energy === a.energyMax ? 0 : a.energyRecoverAt + gained * ENERGY_INTERVAL };
}
export function adminAssetFields(a: PlayerAssets) {
    return a.adminRevision===undefined ? {} : {adminRevision:a.adminRevision};
}
export function energyFields(a: PlayerAssets) {
    return { energy: a.energy, energyMax: a.energyMax, energyRecoverAt: a.energyRecoverAt, ...adminAssetFields(a),
        ...(a.runSeq === undefined ? {} : {runSeq: a.runSeq}) };
}
export class EnergyService {
    constructor(private players: PlayersStore, private now: () => number = Date.now) { }
    private async player(id: string, platform: LoginPlatform): Promise<PlayerDoc & {
        assets: PlayerAssets;
    }> {
        let row = await this.players.getById(id);
        if (!row || row.platform !== platform)
            throw new EnergyError('PLAYER_NOT_FOUND');
        if (row._id !== id || row.kind !== 'player' || row.platform !== platform)
            throw new EnergyError('INTERNAL');
        if (row.assets === undefined) {
            allowInitialAssets(row);
            if (await this.players.initializeAssetsIfMissing(row._id))
                row = { ...row, assets: initialPlayerAssets() };
            else
                row = await this.players.getById(row._id);
        }
        if (!row || row._id !== id || row.kind !== 'player' || row.platform !== platform || !validAssets(row.assets) || (row.recentOps !== undefined && (!Array.isArray(row.recentOps) || row.recentOps.some(v => typeof v !== 'string'))))
            throw new EnergyError('INTERNAL');
        requireWallet(row);
        return row;
    }
    read(id: string, platform: LoginPlatform) { return this.change(id, platform); }
    start(id: string, platform: LoginPlatform, opId: string, runSeq?: number) { return this.change(id, platform, opId, runSeq); }
    private async change(id: string, platform: LoginPlatform, opId?: string, runSeq?: number): Promise<PlayerAssets> {
        const now = this.now();
        for (let attempt = 0; attempt < 3; attempt++) {
            const row = await this.player(id, platform), rec = recover(row.assets, now), charge = !!opId && !row.recentOps?.includes(opId);
            // Once enabled, legacy debits also move the cursor. Within the last eight
            // accepted starts an absent id proves this operation did not win the race.
            const prior = rec.runSeq ?? 0;
            if (charge && runSeq !== undefined && runSeq !== prior + 1) {
                const recent = runSeq <= prior && prior - runSeq < RUN_RECEIPT_LIMIT;
                throw new EnergyError(recent ? 'RUN_SEQUENCE_CONFLICT' : 'RUN_SEQUENCE_STALE', rec);
            }
            const insufficient = charge && rec.energy < 1;
            const next = charge && !insufficient ? { ...rec, energy: rec.energy - 1, energyRecoverAt: rec.energy === rec.energyMax ? now + ENERGY_INTERVAL : rec.energyRecoverAt } : rec;
            if (charge && !insufficient && (runSeq !== undefined || rec.runSeq !== undefined)) {
                if (!Number.isSafeInteger(prior + 1)) throw new EnergyError('INTERNAL');
                next.runSeq = prior + 1;
            }
            const changed = next.energy !== row.assets.energy || next.energyRecoverAt !== row.assets.energyRecoverAt;
            // A read only persists actual recovered energy; schedule-only normalization stays in the response.
            const gained = rec.energy - row.assets.energy;
            if (opId ? changed || charge && !insufficient : gained > 0) {
                if (!await this.players.updateEnergyIfUnchanged(row._id, row.assets, next, charge && !insufficient ? opId : undefined))
                    continue;
            }
            if (insufficient)
                throw new EnergyError('INSUFFICIENT_ENERGY', next);
            return next;
        }
        const final = await this.player(id, platform);
        if (opId && final.recentOps?.includes(opId))
            return final.assets;
        const rec = recover(final.assets, now);
        if (opId && rec.energy < 1 && rec.energyRecoverAt === final.assets.energyRecoverAt)
            throw new EnergyError('INSUFFICIENT_ENERGY', rec);
        throw new EnergyError('INTERNAL');
    }
}
