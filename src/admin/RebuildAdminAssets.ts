import {createHash} from "node:crypto";
import type {LoginPlatform} from "../auth/IdentityProvider.js";
import {energyFullPatch, type PlayerAssets, type PlayerDoc, type PlayersStore} from "../db/players.js";
import type {AdminAuditRepository} from "../domain/admin/AdminRepositories.js";
import {ENERGY_INTERVAL, recover, validAssets} from "../domain/energy/EnergyService.js";
import {requireWallet,MAX_COINS} from "../domain/gold/WalletModel.js";
import {WalletService} from "../domain/gold/WalletService.js";
import {TOOL_KEYS, type SevenSign} from "../domain/rewards/RewardAssetsService.js";
import {canonicalAdminPlayer} from "./RebuildAdminPlayers.js";

const assetNames = ["coins", "energy", ...TOOL_KEYS] as const;
type Asset = typeof assetNames[number];
interface Adjustment {
  asset: Asset;
  delta: number;
  opId: string;
  reason: string;
  expectedRevision: number;
  expectedWalletRevision?: number;
}
interface Actor {
  adminUserId: string;
  requestId: string;
  ip: string;
}
interface Operation {
  opId: string;
  asset: Asset;
  delta: number;
  before: number;
  after: number;
  createdAt: number;
}
interface StoredOperation extends Adjustment, Actor {
  before: number;
  after: number;
  createdAt: number;
}
const operationLimit = 32;

export class RebuildAssetAdjustmentError extends Error {
  constructor(readonly statusCode: 400 | 403 | 404 | 409, readonly code: string, message: string) { super(message); }
}
function invalidRequest() {
  return new RebuildAssetAdjustmentError(400, "ADMIN_REQUEST_INVALID", "管理请求参数无效");
}
function staleRevision() {
  return new RebuildAssetAdjustmentError(409, "ADMIN_ASSET_REVISION_CONFLICT", "玩家资产已更新，请刷新后确认调整");
}
function operationConflict() {
  return new RebuildAssetAdjustmentError(409, "ADMIN_ASSET_OPERATION_CONFLICT", "该操作编号已用于其他调整");
}
function auditId(playerId: string, opId: string) {
  return createHash("sha256").update("assets.adjust:" + playerId + ":" + opId).digest("hex").slice(0, 32);
}
export function parseAssetAdjustment(value: unknown): Adjustment {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidRequest();
  const {asset: requestedAsset, delta, opId, reason, expectedRevision, expectedWalletRevision} = value as Partial<Adjustment>;
  const asset = assetNames.find(name => name === requestedAsset);
  if (Object.keys(value).length !== (asset==="coins" ? 6 : 5) ||
      (asset==="coins" && (typeof expectedWalletRevision!=="number" || !Number.isSafeInteger(expectedWalletRevision) || expectedWalletRevision<0)) || asset === undefined ||
      typeof delta !== "number" || !Number.isSafeInteger(delta) || delta === 0 ||
      typeof opId !== "string" || !/^[0-9a-zA-Z-]{8,64}$/.test(opId) ||
      typeof reason !== "string" || reason.trim().length < 2 || reason.trim().length > 200 ||
      typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw invalidRequest();
  return {asset, delta, opId, reason:reason.trim(), expectedRevision,...(asset==="coins"?{expectedWalletRevision:expectedWalletRevision!}:{})};
}

export class RebuildAdminAssets {
  private readonly wallet:WalletService;
  constructor(private readonly players: PlayersStore, private readonly audits: AdminAuditRepository, private readonly now: () => number) {this.wallet=new WalletService(players,now);}

  async adjust(playerId: string, platform: LoginPlatform | undefined, input: Adjustment, actor: Actor) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this.player(playerId, platform);
      requireWallet(row);
      const assets = row.assets;
      if (!validAssets(assets)) throw new Error("ADMIN_PLAYER_ASSETS_INVALID");
      const history = this.history(row);
      const prior = history.find(operation => operation.opId === input.opId);
      if (prior) return this.replay(row, prior, input, actor);
      const revision = assets.adminRevision ?? 0;
      if (revision !== input.expectedRevision || input.asset==="coins" && row.wallet.revision!==input.expectedWalletRevision) throw staleRevision();
      if (!Number.isSafeInteger(revision + 1)) throw new Error("ADMIN_ASSET_REVISION_EXHAUSTED");
      const createdAt = this.now();
      const plan = this.prepare(row, assets, input, createdAt);
      if (await this.audits.has(auditId(row.playerId, input.opId))) {
        // The audit may have been created by an identical request after our first player read.
        const current = await this.player(playerId, row.platform);
        const committed = this.history(current).find(operation => operation.opId === input.opId);
        if (!committed) throw operationConflict();
        return this.replay(current, committed, input, actor);
      }
      const oldest = history.length === operationLimit ? history[0] : undefined;
      if (oldest && !await this.audits.has(auditId(row.playerId, oldest.opId))) {
        // Save the original audit before the only recoverable copy of this operation leaves the window.
        await this.writeAudit(row.playerId, oldest);
      }
      const operation = {...input, ...actor, before:plan.previous, after:plan.next, createdAt};
      plan.patch.adminAssetOps = [...history, operation].slice(-operationLimit);
      const applied=input.asset==="coins" ? await this.wallet.change(row,{delta:input.delta,before:plan.before,patch:plan.patch})
        : await this.players.updateRewardFieldsIfUnchanged(row._id,plan.before,plan.patch);
      if (applied) {
        return this.finish(await this.player(playerId, row.platform), operation, false);
      }
    }
    throw staleRevision();
  }

  private history(row: PlayerDoc): StoredOperation[] {
    const operations = row.adminAssetOps ?? [];
    if (!Array.isArray(operations) || operations.length > operationLimit) throw new Error("ADMIN_ASSET_OPERATIONS_INVALID");
    return operations as StoredOperation[];
  }

  private replay(row: PlayerDoc, prior: StoredOperation, input: Adjustment, actor: Actor) {
    if (prior.asset !== input.asset || prior.delta !== input.delta || prior.reason !== input.reason ||
        prior.expectedRevision !== input.expectedRevision || prior.expectedWalletRevision !== input.expectedWalletRevision ||
        prior.adminUserId !== actor.adminUserId) throw operationConflict();
    return this.finish(row, prior, true);
  }

  private async player(playerId: string, platform: LoginPlatform | undefined) {
    const row = canonicalAdminPlayer(await this.players.getById("p_" + playerId));
    if (!row || row.playerId !== playerId || (platform && platform !== row.platform))
      throw new RebuildAssetAdjustmentError(404, "PLAYER_NOT_FOUND", "玩家不存在");
    return row;
  }

  prepare(row: PlayerDoc, assets: PlayerAssets, input: Adjustment, now: number) {
    const before: Record<string, unknown> = {kind:row.kind, playerId:row.playerId, platform:row.platform};
    const patch: Record<string, unknown> = {};
    const addMissing = (key: string, value: unknown, fallback: unknown) => {
      if (value === undefined) {
        before[key] = undefined;
        patch[key] = fallback;
      }
    };
    if (row.rewards !== undefined && (!row.rewards || typeof row.rewards !== "object" || Array.isArray(row.rewards)))
      throw new Error("ADMIN_PLAYER_REWARDS_INVALID");
    const initialSign = {progress:0, lastDate:"", firstSevenGot:false};
    const sign = row.rewards?.sevenSign as Partial<SevenSign> | undefined;
    if (sign === undefined) addMissing("rewards.sevenSign", sign, initialSign);
    else {
      if (!sign || typeof sign !== "object" || Array.isArray(sign)) throw new Error("ADMIN_PLAYER_SIGN_INVALID");
      for (const key of ["progress", "lastDate", "firstSevenGot"] as const)
        addMissing("rewards.sevenSign." + key, sign[key], initialSign[key]);
    }
    addMissing("rewards.toolOps", row.rewards?.toolOps, {opIds:[]});
    const rawTools = assets.tools;
    if (rawTools !== undefined && (!rawTools || typeof rawTools !== "object" || Array.isArray(rawTools)))
      throw new Error("ADMIN_PLAYER_TOOLS_INVALID");
    const tools = {undo:rawTools?.undo ?? 0, refresh:rawTools?.refresh ?? 0, hint:rawTools?.hint ?? 0, noAd:rawTools?.noAd ?? 0};
    if (TOOL_KEYS.some(key => rawTools?.[key] !== undefined && (!Number.isSafeInteger(rawTools[key]) || rawTools[key] < 0 || rawTools[key] > 9999)))
      throw new Error("ADMIN_PLAYER_TOOLS_INVALID");

    const recovered = recover(assets, now);
    const {asset, delta} = input;
    const previous = asset === "coins" ? assets.coins : asset === "energy" ? recovered.energy : tools[asset];
    const next = previous + delta;
    const max = asset === "coins" ? MAX_COINS : asset === "energy" ? recovered.energyMax : 9_999;
    if (!Number.isSafeInteger(next) || next < 0 || next > max)
      throw new RebuildAssetAdjustmentError(400, "ADMIN_ASSET_OUT_OF_RANGE", "调整后资产超出允许范围");

    const projected = {...recovered, tools, adminRevision:(assets.adminRevision ?? 0) + 1};
    if (asset === "energy") {
      projected.energy = next;
      if (next === recovered.energyMax) {
        projected.energyRecoverAt = 0;
        if (recovered.energy < next) projected.energyFullAt = now;
      } else if (recovered.energy === recovered.energyMax) projected.energyRecoverAt = now + ENERGY_INTERVAL;
    } else if(asset!=="coins") {
      tools[asset] = next;
    }
    before["assets.adminRevision"] = assets.adminRevision;
    before["assets.energy"] = assets.energy;
    before["assets.energyRecoverAt"] = assets.energyRecoverAt;
    patch["assets.adminRevision"] = projected.adminRevision;
    Object.assign(patch, energyFullPatch(assets, projected));
    if (projected.energy !== assets.energy) patch["assets.energy"] = projected.energy;
    if (projected.energyRecoverAt !== assets.energyRecoverAt) patch["assets.energyRecoverAt"] = projected.energyRecoverAt;
    if (asset === "coins") before["assets.coins"] = assets.coins;
    if (rawTools === undefined) addMissing("assets.tools", rawTools, tools);
    else {
      for (const key of TOOL_KEYS) addMissing("assets.tools." + key, rawTools[key], tools[key]);
      if (asset !== "coins" && asset !== "energy") {
        before["assets.tools." + asset] = rawTools[asset];
        patch["assets.tools." + asset] = tools[asset];
      }
    }
    return {before, patch, previous, next};
  }

  private async finish(row: PlayerDoc, stored: StoredOperation, alreadyApplied: boolean) {
    const {opId, asset, delta, before, after, createdAt} = stored;
    const operation: Operation = {opId, asset, delta, before, after, createdAt};
    await this.writeAudit(row.playerId, stored);
    return {row, operation, alreadyApplied};
  }

  private writeAudit(playerId: string, stored: StoredOperation) {
    const {opId, asset, delta, before, after, createdAt, adminUserId, requestId, ip, reason, expectedRevision} = stored;
    return this.audits.append({
      id:auditId(playerId, opId),
      adminUserId, action:"assets.adjust", requestId, ip, createdAt, targetPlayerId:playerId, reason,
      metadata:{opId, asset, delta, before, after, adminRevision:expectedRevision + 1},
    });
  }
}
