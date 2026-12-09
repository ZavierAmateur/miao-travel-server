import type { LoginPlatform } from "../auth/IdentityProvider.js";
import { isMissingDocument } from "../infrastructure/persistence/CloudBaseErrors.js";
import type { CloudBaseCollectionReference } from "../infrastructure/persistence/CloudBaseDatabase.js";
export interface PlayerAssets { coins: number; energy: number; energyMax: number; energyRecoverAt: number; }
export interface PlayerDoc {
  _id: string;
  playerId?: string;
  platform: LoginPlatform;
  appId: string;
  openId: string;
  createdAt: number;
  lastLoginAt: number;
  assets?: unknown;
  recentOps?: string[];
}
export const PLAYER_ID_COUNTER = "_player_id_counter";
export function isNumericPlayerId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{7}$/.test(value) && Number(value) >= 10000001;
}
export interface PlayersStore {
  allocatePlayerId(): Promise<string>;
  assignPlayerIdIfMissing(id: string, playerId: string): Promise<boolean>;
  getById(id: string): Promise<PlayerDoc | undefined>;
  getByPlayerId(playerId: string, platform: LoginPlatform): Promise<PlayerDoc | undefined>;
  initializeAssetsIfMissing(id: string): Promise<boolean>;
  updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string): Promise<boolean>;
  create(player: PlayerDoc): Promise<void>;
  updateLastLogin(id: string, time: number): Promise<void>;
}
export function isDuplicateKey(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; message?: unknown };
  if (value.code === "DATABASE_DUPLICATE_WRITE") return true;
  // Observed HTTP adapter wraps Mongo's _id conflict as DATABASE_REQUEST_FAILED.
  // Require the actual E11000 primary-key marker; generic request failures are not races.
  return (
    value.code === "DATABASE_REQUEST_FAILED" &&
    typeof value.message === "string" &&
    /\bE11000 duplicate key error\b[\s\S]*\bindex:\s*_id_\s+dup key:/.test(
      value.message,
    )
  );
}
export class CloudBasePlayers implements PlayersStore {
  constructor(private readonly collection: CloudBaseCollectionReference, private readonly missingFieldQuery?: unknown, private readonly commands?: {neq?(value: unknown): unknown; push?(value: unknown): unknown}) {}
  async allocatePlayerId(): Promise<string> {
    for (let attempt = 0; attempt < 64; attempt++) {
      const row = await this.getById(PLAYER_ID_COUNTER) as unknown as { value: unknown } | undefined;
      if (!row) {
        try {
          await this.collection.add({ _id: PLAYER_ID_COUNTER, kind: "player-id-counter", value: 10000002 });
          return "10000002";
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          continue;
        }
      }
      const current = row.value;
      if (typeof current !== "number" || !Number.isSafeInteger(current) || current < 10000001 || current >= 99999999) throw new Error("PLAYER_ID_COUNTER_INVALID_OR_EXHAUSTED");
      const next = current + 1;
      // Conditional update grants this number to exactly one process. 10000001 stays reserved.
      const result = await this.collection.where({ _id: PLAYER_ID_COUNTER, value: current }).update({ value: next });
      if (result.updated === 1) return String(next);
    }
    throw new Error("PLAYER_ID_COUNTER_BUSY");
  }
  async assignPlayerIdIfMissing(id: string, playerId: string): Promise<boolean> {
    if (!isNumericPlayerId(playerId) || this.missingFieldQuery === undefined) throw new Error("PLAYER_ID_ASSIGNMENT_INVALID");
    const result = await this.collection.where({ _id: id, playerId: this.missingFieldQuery }).update({ playerId });
    return result.updated === 1;
  }
  async getById(id: string): Promise<PlayerDoc | undefined> {
    try {
      const result = await this.collection.doc(id).get();
      if (!Array.isArray(result.data))
        throw new Error("PLAYER_RESPONSE_INVALID");
      return result.data[0] as PlayerDoc | undefined;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (
        isMissingDocument(error) &&
        (code === undefined || code === "DOCUMENT_NOT_FOUND")
      )
        return undefined;
      throw error;
    }
  }
  async getByPlayerId(playerId: string, platform: LoginPlatform): Promise<PlayerDoc | undefined> {
    const result = await this.collection.where({ playerId, platform }).limit(2).get();
    if (!Array.isArray(result.data) || result.data.length > 1) throw new Error("PLAYER_LOOKUP_INVALID");
    return result.data[0] as PlayerDoc | undefined;
  }
  async initializeAssetsIfMissing(id: string): Promise<boolean> {
    if (this.missingFieldQuery === undefined) throw new Error("ASSET_INITIALIZATION_UNAVAILABLE");
    const result = await this.collection.where({ _id: id, assets: this.missingFieldQuery }).update({
      assets: { coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0 },
    });
    if (result.updated !== 0 && result.updated !== 1) throw new Error("ASSET_INITIALIZATION_INVALID");
    return result.updated === 1;
  }
  async updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string): Promise<boolean> {
    if (next.energy < 0 || next.energy > 10) throw new Error("ENERGY_INVALID");
    if (opId && (!this.commands?.neq || !this.commands?.push)) throw new Error("ENERGY_COMMANDS_UNAVAILABLE");
    const filter = {_id: id, "assets.energy": before.energy, "assets.energyRecoverAt": before.energyRecoverAt,
      ...(opId ? {recentOps: this.commands!.neq!(opId)} : {})};
    const patch = {"assets.energy": next.energy, "assets.energyRecoverAt": next.energyRecoverAt,
      ...(opId ? {recentOps: this.commands!.push!({each: [opId], slice: -8})} : {})};
    const result = await this.collection.where(filter).update(patch);
    if (result.updated !== 0 && result.updated !== 1) throw new Error("ENERGY_UPDATE_INVALID");
    return result.updated === 1;
  }
  async create(player: PlayerDoc): Promise<void> {
    await this.collection.add(player);
  }
  async updateLastLogin(id: string, time: number): Promise<void> {
    const result = await this.collection
      .where({ _id: id })
      .update({ lastLoginAt: time });
    if (result.updated !== 1) throw new Error("PLAYER_UPDATE_FAILED");
  }
}
/** Explicit local development only. CloudBase failures never fall back here. */
export class MemoryPlayers implements PlayersStore {
  private rows = new Map<string, PlayerDoc>();
  private lastPlayerId = 10000001;
  allocatePlayerId(): Promise<string> {
    if (this.lastPlayerId >= 99999999) return Promise.reject(new Error("PLAYER_ID_EXHAUSTED"));
    return Promise.resolve(String(++this.lastPlayerId));
  }
  assignPlayerIdIfMissing(id: string, playerId: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.playerId !== undefined) return Promise.resolve(false);
    row.playerId = playerId;
    return Promise.resolve(true);
  }
  getById(id: string): Promise<PlayerDoc | undefined> {
    const row = this.rows.get(id);
    return Promise.resolve(row ? structuredClone(row) : undefined);
  }
  getByPlayerId(playerId: string, platform: LoginPlatform): Promise<PlayerDoc | undefined> {
    const matches = [...this.rows.values()].filter(row => row.playerId === playerId && row.platform === platform);
    if (matches.length > 1) return Promise.reject(new Error("PLAYER_LOOKUP_INVALID"));
    return Promise.resolve(matches[0] ? structuredClone(matches[0]) : undefined);
  }
  initializeAssetsIfMissing(id: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || Object.hasOwn(row, "assets")) return Promise.resolve(false);
    row.assets = { coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0 };
    return Promise.resolve(true);
  }
  updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string): Promise<boolean> {
    const row = this.rows.get(id), current = row?.assets as PlayerAssets | undefined;
    if (!row || !current || current.energy !== before.energy || current.energyRecoverAt !== before.energyRecoverAt || (opId && row.recentOps?.includes(opId))) return Promise.resolve(false);
    if (next.energy < 0 || next.energy > 10) return Promise.reject(new Error("ENERGY_INVALID"));
    row.assets = {...current, energy: next.energy, energyRecoverAt: next.energyRecoverAt};
    if (opId) row.recentOps = [...(row.recentOps ?? []), opId].slice(-8);
    return Promise.resolve(true);
  }
  create(player: PlayerDoc): Promise<void> {
    if (this.rows.has(player._id))
      return Promise.reject(
        Object.assign(new Error("duplicate"), {
          code: "DATABASE_DUPLICATE_WRITE",
        }),
      );
    this.rows.set(player._id, structuredClone(player));
    return Promise.resolve();
  }
  updateLastLogin(id: string, time: number): Promise<void> {
    const row = this.rows.get(id);
    if (!row) return Promise.reject(new Error("PLAYER_UPDATE_FAILED"));
    row.lastLoginAt = time;
    return Promise.resolve();
  }
}
