import { isNumericPlayerId, type PlayerDoc } from "../db/players.js";
import type { LoginPlatform } from "../auth/IdentityProvider.js";
import type { ProfilesStore } from "../db/profiles.js";
import type { CloudBaseCollectionReference, CloudBaseDatabase } from "../infrastructure/persistence/CloudBaseDatabase.js";
import { isMissingDocument } from "../infrastructure/persistence/CloudBaseErrors.js";
import {requireWallet} from "../domain/gold/WalletModel.js";
import { recover, validAssets } from "../domain/energy/EnergyService.js";

export interface AdminPlayerQuery { platform?: LoginPlatform; before?: string; limit: number; }
export interface AdminPlayerReader {
  get(playerId: string): Promise<PlayerDoc | undefined>;
  list(query: AdminPlayerQuery): Promise<readonly PlayerDoc[]>;
}
export function canonicalAdminPlayer(value: unknown): PlayerDoc | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as PlayerDoc;
  return row.kind === "player" && isNumericPlayerId(row.playerId) && row._id === "p_" + row.playerId
    && (row.platform === "wechat" || row.platform === "douyin") ? row : undefined;
}
export class CloudBaseRebuildAdminPlayers implements AdminPlayerReader {
  constructor(private readonly collection: CloudBaseCollectionReference, private readonly commands: Pick<CloudBaseDatabase["command"],"lt">) {}
  async get(id: string): Promise<PlayerDoc | undefined> {
    try { const result = await this.collection.doc("p_" + id).get(); const row = canonicalAdminPlayer(result.data[0]); return row?.playerId === id ? row : undefined; }
    catch (error) { if (isMissingDocument(error)) return undefined; throw error; }
  }
  async list(query: AdminPlayerQuery): Promise<readonly PlayerDoc[]> {
    const result = await this.collection.where({kind:"player",...(query.platform ? {platform:query.platform} : {}),...(query.before ? {playerId:this.commands.lt(query.before)} : {})})
      .orderBy("playerId","desc").limit(query.limit).get();
    return result.data.flatMap(value => { const row = canonicalAdminPlayer(value); return row ? [row] : []; });
  }
}
export async function presentAdminPlayer(row: PlayerDoc, profiles: ProfilesStore, now: number) {
  let assets = null;
  if (row.assets !== undefined) {
    if (!validAssets(row.assets)) throw new Error("ADMIN_PLAYER_ASSETS_INVALID");
    const stored = row.assets;
    requireWallet(row);
    const projected = recover(stored, now);
    const raw = stored.tools;
    const tools = {undo:raw?.undo ?? 0,refresh:raw?.refresh ?? 0,hint:raw?.hint ?? 0,noAd:raw?.noAd ?? 0};
    const adminRevision=stored.adminRevision??0;
    if (Object.values(tools).some(value => !Number.isSafeInteger(value) || value < 0 || value > 9999)) throw new Error("ADMIN_TOOLS_INVALID");
    assets = {coins:stored.coins,adminRevision,walletRevision:row.wallet.revision,
      energy:projected.energy,energyMax:projected.energyMax,energyRecoverAt:projected.energyRecoverAt,tools};
  }
  const save = row.save as {highestClearedLevel?:unknown;saveUpdatedAt?:unknown} | undefined;
  let progress = null;
  if (save !== undefined) {
    if (!save || typeof save.highestClearedLevel !== "number" || !Number.isSafeInteger(save.highestClearedLevel) || save.highestClearedLevel < 0
      || typeof save.saveUpdatedAt !== "number" || !Number.isSafeInteger(save.saveUpdatedAt) || save.saveUpdatedAt < 0) throw new Error("ADMIN_SAVE_INVALID");
    progress = {highestClearedLevel:save.highestClearedLevel,currentLevel:Math.min(save.highestClearedLevel + 1,150),saveUpdatedAt:save.saveUpdatedAt};
  }
  return {id:row.playerId,platform:row.platform,appId:row.appId,createdAt:row.createdAt,lastLoginAt:row.lastLoginAt,
    profile:(await profiles.get(row.playerId)) ?? null,assets,progress,snapshotAt:now};
}
