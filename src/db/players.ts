import type { LoginPlatform } from "../auth/IdentityProvider.js";
import { isMissingDocument } from "../infrastructure/persistence/CloudBaseErrors.js";
import type { CloudBaseCollectionReference } from "../infrastructure/persistence/CloudBaseDatabase.js";
export const RUN_RECEIPT_LIMIT = 8;
export const REMOVE_FIELD=Symbol('remove-field');
export interface PlayerTools {undo: number; refresh: number; hint: number; noAd: number;}
export interface PlayerAssets {
  coins: number;
  energy: number;
  energyMax: number;
  energyRecoverAt: number;
  /** Server-only time at which the last recovery cycle reached the cap. */
  energyFullAt?: number;
  runSeq?: number;
  tools?: PlayerTools;
  adminRevision?: number;
}
export function energyFullPatch(before: PlayerAssets, next: PlayerAssets) {
  return next.energyFullAt !== undefined && next.energyFullAt !== before.energyFullAt
    ? {"assets.energyFullAt": next.energyFullAt} : {};
}
export function initialPlayerAssets(): PlayerAssets {
  return {coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0};
}
export interface PlayerProgress { progressRevision?: number; highestClearedLevel: number; saveUpdatedAt: number; }
export interface PlayerAdEnergy {date: string; count: number; claimIds: string[];}
export interface PlayerDoc {
  _id: string;
  kind: "player";
  playerId: string;
  platform: LoginPlatform;
  appId: string;
  openId?: string;
  /** Verified SHA256 of [platform, appId, openId]; supports pre-created identities. */
  identityHash?: string;
  createdAt: number;
  lastLoginAt: number;
  assets?: unknown;
  wallet?: unknown;
  shopPurchases?: unknown;
  save?: unknown;
  recentOps?: string[];
  adminAssetOps?: unknown;
  adminDataOps?: unknown;
  rewards?: {adEnergy?: unknown; [key: string]: unknown};
}
/** Login lookup only. Gameplay state belongs exclusively to p_<playerId>. */
export interface IdentityDoc {
  _id: string;
  kind: "identity";
  playerId: string;
  platform: LoginPlatform;
  appId: string;
  openId?: string;
  /** Verified SHA256 of [platform, appId, openId]; supports pre-created identities. */
  identityHash?: string;
  createdAt: number;
}
export const PLAYER_ID_COUNTER = "_player_id_counter";
export function isNumericPlayerId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{7}$/.test(value) && Number(value) >= 10000001;
}
export interface PlayersStore {
  allocatePlayerId(): Promise<string>;
  getIdentityById(id: string): Promise<IdentityDoc | undefined>;
  createIdentity(identity: IdentityDoc): Promise<void>;
  getById(id: string): Promise<PlayerDoc | undefined>;
  initializeAssetsIfMissing(id: string): Promise<boolean>;
  updateProgressIfUnchanged(id: string, before: PlayerProgress | undefined, next: PlayerProgress): Promise<boolean>;
  updateAdEnergyIfUnchanged(id: string, before: PlayerAssets, reward: PlayerAdEnergy | undefined, next: PlayerAssets, nextReward: PlayerAdEnergy): Promise<boolean>;
  updateRewardFieldsIfUnchanged(id: string, before: Record<string, unknown>, patch: Record<string, unknown>): Promise<boolean>;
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
function checkPlayerWrite(result: {code?:string; message?:string}, fallback: string) {
  if (result.code) throw Object.assign(new Error(result.message || fallback), {code:result.code});
}
export class CloudBasePlayers implements PlayersStore {
  constructor(private readonly collection: CloudBaseCollectionReference, private readonly missingFieldQuery?: unknown, private readonly commands?: {neq?(value: unknown): unknown; push?(value: unknown): unknown; remove?():unknown; set?(value:unknown):unknown; eq?(value:unknown):unknown}) {}
  async allocatePlayerId(): Promise<string> {
    for (let attempt = 0; attempt < 64; attempt++) {
      const row = await this.getById(PLAYER_ID_COUNTER) as unknown as { value: unknown } | undefined;
      if (!row) {
        try {
          const result = await this.collection.add({ _id: PLAYER_ID_COUNTER, kind: "player-id-counter", value: 10000002 });
          checkPlayerWrite(result, "PLAYER_ID_COUNTER_CREATE_FAILED");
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
      checkPlayerWrite(result, "PLAYER_ID_COUNTER_UPDATE_FAILED");
      if (result.updated === 1) return String(next);
      if (result.updated !== 0) throw new Error("PLAYER_ID_COUNTER_UPDATE_INVALID");
    }
    throw new Error("PLAYER_ID_COUNTER_BUSY");
  }
  async getIdentityById(id: string): Promise<IdentityDoc | undefined> {
    return this.readDocument<IdentityDoc>(id);
  }
  async createIdentity(identity: IdentityDoc): Promise<void> {
    const result=await this.collection.add(identity);
    checkPlayerWrite(result, "IDENTITY_CREATE_FAILED");
  }
  getById(id: string): Promise<PlayerDoc | undefined> {
    return this.readDocument<PlayerDoc>(id);
  }
  private async readDocument<T>(id: string): Promise<T | undefined> {
    try {
      const result = await this.collection.doc(id).get();
      if (result.code || !Array.isArray(result.data))
        throw new Error("PLAYER_RESPONSE_INVALID");
      return result.data[0] as T | undefined;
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
  async initializeAssetsIfMissing(id: string): Promise<boolean> {
    if (this.missingFieldQuery === undefined) throw new Error("ASSET_INITIALIZATION_UNAVAILABLE");
    const result = await this.collection.where({ _id: id, assets: this.missingFieldQuery }).update({
      assets: initialPlayerAssets(),
    });
    if (result.code || result.updated !== 0 && result.updated !== 1) throw new Error("ASSET_INITIALIZATION_INVALID");
    return result.updated === 1;
  }
  private adminRevisionFilter(value: number | undefined) {
    if (value === undefined && this.missingFieldQuery === undefined) throw new Error("ADMIN_REVISION_CHECK_UNAVAILABLE");
    return {"assets.adminRevision": value ?? this.missingFieldQuery};
  }
  async updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string): Promise<boolean> {
    if (next.energy < 0 || next.energy > 10) throw new Error("ENERGY_INVALID");
    if (opId && next.runSeq !== undefined && before.runSeq === undefined && this.missingFieldQuery === undefined)
      throw new Error("RUN_SEQUENCE_INITIALIZATION_UNAVAILABLE");
    // A delayed start can consume a point and recover it in the same write.
    const checkFull = !!opId && next.runSeq !== undefined && before.energy === before.energyMax;
    if (checkFull && before.energyFullAt === undefined && this.missingFieldQuery === undefined)
      throw new Error("ENERGY_FULL_CHECK_UNAVAILABLE");
    if (opId && (!this.commands?.neq || !this.commands?.push)) throw new Error("ENERGY_COMMANDS_UNAVAILABLE");
    const filter = {_id: id, "assets.energy": before.energy, "assets.energyRecoverAt": before.energyRecoverAt,
      ...this.adminRevisionFilter(before.adminRevision),
      ...(opId && next.runSeq !== undefined ? {"assets.runSeq": before.runSeq ?? this.missingFieldQuery} : {}),
      ...(checkFull ? {"assets.energyFullAt": before.energyFullAt ?? this.missingFieldQuery} : {}),
      ...(opId ? {recentOps: this.commands!.neq!(opId)} : {})};
    const patch = {...energyFullPatch(before, next), "assets.energy": next.energy, "assets.energyRecoverAt": next.energyRecoverAt,
      ...(opId && next.runSeq !== undefined ? {"assets.runSeq": next.runSeq} : {}),
      ...(opId ? {recentOps: this.commands!.push!({each: [opId], slice: -RUN_RECEIPT_LIMIT})} : {})};
    const result = await this.collection.where(filter).update(patch);
    if (result.code || result.updated !== 0 && result.updated !== 1) throw new Error("ENERGY_UPDATE_INVALID");
    return result.updated === 1;
  }
  async updateAdEnergyIfUnchanged(id: string, before: PlayerAssets, reward: PlayerAdEnergy | undefined, next: PlayerAssets, nextReward: PlayerAdEnergy): Promise<boolean> {
    if (reward === undefined && this.missingFieldQuery === undefined) throw new Error("AD_ENERGY_INITIALIZATION_UNAVAILABLE");
    const filter = {_id: id, "assets.energy": before.energy, "assets.energyRecoverAt": before.energyRecoverAt,
      ...this.adminRevisionFilter(before.adminRevision),
      ...(reward === undefined ? {"rewards.adEnergy": this.missingFieldQuery}
        : {"rewards.adEnergy.date": reward.date, "rewards.adEnergy.count": reward.count})};
    const result = await this.collection.where(filter).update({"assets.energy": next.energy,
      "assets.energyRecoverAt": next.energyRecoverAt, ...energyFullPatch(before, next), "rewards.adEnergy": nextReward});
    if (result.code || result.updated !== 0 && result.updated !== 1) throw new Error("AD_ENERGY_UPDATE_INVALID");
    return result.updated === 1;
  }
  async updateProgressIfUnchanged(id: string, before: PlayerProgress | undefined, next: PlayerProgress): Promise<boolean> {
    if (before === undefined && this.missingFieldQuery === undefined) throw new Error("SAVE_INITIALIZATION_UNAVAILABLE");
    const filter = before === undefined ? {_id: id, save: this.missingFieldQuery}
      : {_id: id, "save.highestClearedLevel": before.highestClearedLevel, "save.saveUpdatedAt": before.saveUpdatedAt};
    const patch = before === undefined ? {save: next}
      : {"save.highestClearedLevel": next.highestClearedLevel, "save.saveUpdatedAt": next.saveUpdatedAt, ...(next.progressRevision ? {"save.progressRevision": next.progressRevision} : {})};
    const result = await this.collection.where(filter).update(patch);
    if (result.code || result.updated !== 0 && result.updated !== 1) throw new Error("SAVE_UPDATE_INVALID");
    return result.updated === 1;
  }
  async updateRewardFieldsIfUnchanged(id: string, before: Record<string, unknown>, patch: Record<string, unknown>): Promise<boolean> {
    if (Object.values(before).includes(undefined) && this.missingFieldQuery === undefined) throw new Error("REWARD_INITIALIZATION_UNAVAILABLE");
    const filter = Object.fromEntries(Object.entries(before).map(([key,value]) => [key, value === undefined ? this.missingFieldQuery : value && typeof value === "object" && this.commands?.eq ? this.commands.eq(value) : value]));
    const encoded=Object.fromEntries(Object.entries(patch).map(([key,value])=>{
      if(value===REMOVE_FIELD){
        if(!this.commands?.remove)throw Error('REMOVE_COMMAND_UNAVAILABLE');
        return [key,this.commands.remove()];
      }
      // The SDK merges nested plain objects by default. Replace complete wallet/receipt snapshots.
      return [key,value && typeof value==='object' && !Array.isArray(value) && this.commands?.set ? this.commands.set(value) : value];
    }));
    const result = await this.collection.where({_id:id,...filter}).update(encoded);
    if (result.code || result.updated !== 0 && result.updated !== 1) throw new Error("REWARD_UPDATE_INVALID");
    return result.updated === 1;
  }
  async create(player: PlayerDoc): Promise<void> {
    const result=await this.collection.add(player);
    checkPlayerWrite(result, "PLAYER_CREATE_FAILED");
  }
  async updateLastLogin(id: string, time: number): Promise<void> {
    const result = await this.collection
      .where({ _id: id })
      .update({ lastLoginAt: time });
    if (result.code || result.updated !== 1) throw new Error("PLAYER_UPDATE_FAILED");
  }
}
/** Explicit local development only. CloudBase failures never fall back here. */
export class MemoryPlayers implements PlayersStore {
  private rows = new Map<string, PlayerDoc>();
  private identities = new Map<string, IdentityDoc>();
  private lastPlayerId = 10000001;
  allocatePlayerId(): Promise<string> {
    if (this.lastPlayerId >= 99999999) return Promise.reject(new Error("PLAYER_ID_EXHAUSTED"));
    return Promise.resolve(String(++this.lastPlayerId));
  }
  getIdentityById(id: string): Promise<IdentityDoc | undefined> {
    const row = this.identities.get(id);
    return Promise.resolve(row ? structuredClone(row) : undefined);
  }
  createIdentity(identity: IdentityDoc): Promise<void> {
    if (this.identities.has(identity._id)) return Promise.reject(Object.assign(new Error("duplicate"), {code: "DATABASE_DUPLICATE_WRITE"}));
    this.identities.set(identity._id, structuredClone(identity));
    return Promise.resolve();
  }
  getById(id: string): Promise<PlayerDoc | undefined> {
    const row = this.rows.get(id);
    return Promise.resolve(row ? structuredClone(row) : undefined);
  }
  initializeAssetsIfMissing(id: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || Object.hasOwn(row, "assets")) return Promise.resolve(false);
    row.assets = initialPlayerAssets();
    return Promise.resolve(true);
  }
  updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string): Promise<boolean> {
    const row = this.rows.get(id), current = row?.assets as PlayerAssets | undefined;
    if (!row || !current || current.energy !== before.energy || current.energyRecoverAt !== before.energyRecoverAt || current.adminRevision !== before.adminRevision
      || (opId && (row.recentOps?.includes(opId) || current.runSeq !== before.runSeq
        || (before.energy === before.energyMax && current.energyFullAt !== before.energyFullAt)))) return Promise.resolve(false);
    if (next.energy < 0 || next.energy > 10) return Promise.reject(new Error("ENERGY_INVALID"));
    row.assets = {...current, energy: next.energy, energyRecoverAt: next.energyRecoverAt,
      ...(next.energyFullAt !== undefined ? {energyFullAt: next.energyFullAt} : {}),
      ...(opId && next.runSeq !== undefined ? {runSeq: next.runSeq} : {})};
    if (opId) row.recentOps = [...(row.recentOps ?? []), opId].slice(-RUN_RECEIPT_LIMIT);
    return Promise.resolve(true);
  }
  updateAdEnergyIfUnchanged(id: string, before: PlayerAssets, reward: PlayerAdEnergy | undefined, next: PlayerAssets, nextReward: PlayerAdEnergy): Promise<boolean> {
    const row = this.rows.get(id), current = row?.assets as PlayerAssets | undefined;
    const previous = row?.rewards?.adEnergy as PlayerAdEnergy | undefined;
    if (!row || !current || current.energy !== before.energy || current.energyRecoverAt !== before.energyRecoverAt || current.adminRevision !== before.adminRevision
      || (reward === undefined ? previous !== undefined : !previous || previous.date !== reward.date || previous.count !== reward.count)) return Promise.resolve(false);
    row.assets = {...current, energy: next.energy, energyRecoverAt: next.energyRecoverAt,
      ...(next.energyFullAt !== undefined && next.energyFullAt !== before.energyFullAt ? {energyFullAt: next.energyFullAt} : {})};
    row.rewards = {...row.rewards, adEnergy: structuredClone(nextReward)};
    return Promise.resolve(true);
  }
  updateProgressIfUnchanged(id: string, before: PlayerProgress | undefined, next: PlayerProgress): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row) return Promise.resolve(false);
    const current = row.save as PlayerProgress | undefined;
    if (before === undefined ? Object.hasOwn(row, "save")
      : !current || current.highestClearedLevel !== before.highestClearedLevel || current.saveUpdatedAt !== before.saveUpdatedAt || current.progressRevision !== before.progressRevision)
      return Promise.resolve(false);
    row.save = structuredClone(next);
    return Promise.resolve(true);
  }
  updateRewardFieldsIfUnchanged(id: string, before: Record<string, unknown>, patch: Record<string, unknown>): Promise<boolean> {
    const row=this.rows.get(id);
    const at=(path:string):unknown=>path.split('.').reduce<unknown>((v,k)=>v && typeof v === 'object' ? (v as Record<string,unknown>)[k] : undefined,row);
    if (!row || Object.entries(before).some(([key,value])=>JSON.stringify(at(key))!==JSON.stringify(value))) return Promise.resolve(false);
    for(const [path,value] of Object.entries(patch)) {
      const keys=path.split('.');let target=row as unknown as Record<string,unknown>;
      for(const key of keys.slice(0,-1)) {
        if (!target[key] || typeof target[key] !== 'object') target[key]={};
        target=target[key] as Record<string,unknown>;
      }
      if(value===REMOVE_FIELD)delete target[keys[keys.length-1]!];
      else target[keys[keys.length-1]!]=structuredClone(value);
    }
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
