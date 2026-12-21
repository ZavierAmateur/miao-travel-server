import { isDeepStrictEqual } from "node:util";
import type { Pool } from "pg";
import type { AdminPlayerQuery, AdminPlayerReader } from "../../admin/RebuildAdminPlayers.js";
import {
  initialPlayerAssets,
  isNumericPlayerId,
  REMOVE_FIELD,
  RUN_RECEIPT_LIMIT,
  type IdentityDoc,
  type PlayerAdEnergy,
  type PlayerAssets,
  type PlayerDoc,
  type PlayerProgress,
  type PlayersStore,
} from "../players.js";
import { transaction } from "./database.js";

function playerId(key: string) {
  const id = key.slice(2);
  if (!key.startsWith("p_") || !isNumericPlayerId(id)) throw Error("PLAYER_KEY_INVALID");
  return id;
}

function pathKeys(path: string) {
  const keys = path.split(".");
  if (keys.some((k) => !k || ["__proto__", "constructor", "prototype"].includes(k)))
    throw Error("INVALID_PATCH_PATH");
  return keys;
}

function field(row: PlayerDoc, path: string) {
  return pathKeys(path).reduce<unknown>(
    (v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined),
    row,
  );
}

function patchFields(row: PlayerDoc, patch: Record<string, unknown>) {
  for (const [path, value] of Object.entries(patch)) {
    const keys = pathKeys(path),
      key = keys.pop()!;
    let target = row as unknown as Record<string, unknown>;
    for (const part of keys) {
      if (!Object.hasOwn(target, part)) target[part] = {};
      const nested = target[part];
      if (!nested || typeof nested !== "object" || Array.isArray(nested)) throw Error("INVALID_PATCH_PARENT");
      target = nested as Record<string, unknown>;
    }
    if (value === REMOVE_FIELD) delete target[key];
    else target[key] = value;
  }
}

function energyPatch(row: PlayerDoc, before: PlayerAssets, next: PlayerAssets, opId?: string) {
  const current = row.assets as PlayerAssets | undefined;
  if (
    !current ||
    current.energy !== before.energy ||
    current.energyRecoverAt !== before.energyRecoverAt ||
    current.adminRevision !== before.adminRevision
  )
    return false;
  if (
    opId &&
    (row.recentOps?.includes(opId) ||
      current.runSeq !== before.runSeq ||
      (before.energy === before.energyMax && before.energyFullAt !== current.energyFullAt))
  )
    return false;
  if (!Number.isSafeInteger(next.energy) || next.energy < 0 || next.energy > 10)
    throw Error("ENERGY_INVALID");
  row.assets = {
    ...current,
    energy: next.energy,
    energyRecoverAt: next.energyRecoverAt,
    ...(next.energyFullAt !== undefined && next.energyFullAt !== before.energyFullAt
      ? { energyFullAt: next.energyFullAt }
      : {}),
    ...(opId && next.runSeq !== undefined ? { runSeq: next.runSeq } : {}),
  };
  if (opId) row.recentOps = [...(row.recentOps ?? []), opId].slice(-RUN_RECEIPT_LIMIT);
  return true;
}

// Login already verifies the platform hash on reads. Do not persist a second, raw identifier.
function storedIdentity(doc: IdentityDoc | PlayerDoc) {
  if (!doc.identityHash) throw Error("IDENTITY_HASH_MISSING");
  const copy = { ...doc };
  delete copy.openId;
  return copy;
}

export class PgPlayers implements PlayersStore, AdminPlayerReader {
  constructor(private readonly pool: Pool) {}
  async allocatePlayerId() {
    const result = await this.pool.query<{ id: string }>("SELECT nextval('player_ids')::text AS id");
    return result.rows[0]!.id;
  }
  async getIdentityById(id: string) {
    const result = await this.pool.query<{ doc: IdentityDoc }>(
      "SELECT doc FROM player_identities WHERE identity_id=$1",
      [id],
    );
    return result.rows[0]?.doc;
  }
  private async insert(sql: string, args: unknown[]) {
    const result = await this.pool.query(sql, args);
    if (!result.rowCount) throw Object.assign(Error("duplicate"), { code: "DATABASE_DUPLICATE_WRITE" });
  }
  createIdentity(doc: IdentityDoc) {
    return this.insert(
      "INSERT INTO player_identities(identity_id,player_id,doc) VALUES ($1,$2,$3) ON CONFLICT(identity_id) DO NOTHING",
      [doc._id, doc.playerId, storedIdentity(doc)],
    );
  }
  create(doc: PlayerDoc) {
    return this.insert(
      "INSERT INTO players(player_id,doc) VALUES ($1,$2) ON CONFLICT(player_id) DO NOTHING",
      [playerId(doc._id), storedIdentity(doc)],
    );
  }
  getById(key: string) {
    return this.get(playerId(key));
  }
  async get(id: string) {
    const result = await this.pool.query<{ doc: PlayerDoc }>("SELECT doc FROM players WHERE player_id=$1", [
      id,
    ]);
    return result.rows[0]?.doc;
  }
  async list(q: AdminPlayerQuery) {
    const result = await this.pool.query<{ doc: PlayerDoc }>(
      `SELECT doc FROM players
    WHERE ($1::integer IS NULL OR player_id<$1) AND ($2::text IS NULL OR doc->>'platform'=$2)
    ORDER BY player_id DESC LIMIT $3`,
      [q.before, q.platform, q.limit],
    );
    return result.rows.map((r) => r.doc);
  }
  async updateLastLogin(key: string, at: number) {
    const result = await this.pool.query(
      "UPDATE players SET doc=jsonb_set(doc,'{lastLoginAt}',to_jsonb($2::bigint)) WHERE player_id=$1",
      [playerId(key), at],
    );
    if (!result.rowCount) throw Error("PLAYER_UPDATE_FAILED");
  }
  // Lock only this player's row. Check the caller's snapshot after taking the lock,
  // then merge into the latest document so concurrent changes to other fields survive.
  private mutate(key: string, apply: (doc: PlayerDoc) => boolean) {
    const id = playerId(key);
    return transaction(this.pool, async (client) => {
      const { rows } = await client.query<{ doc: PlayerDoc }>(
        "SELECT doc FROM players WHERE player_id=$1 FOR UPDATE",
        [id],
      );
      const doc = rows[0]?.doc;
      if (!doc || !apply(doc)) return false;
      await client.query("UPDATE players SET doc=$1 WHERE player_id=$2", [doc, id]);
      return true;
    });
  }
  initializeAssetsIfMissing(id: string) {
    return this.mutate(id, (row) => {
      if (Object.hasOwn(row, "assets")) return false;
      row.assets = initialPlayerAssets();
      return true;
    });
  }
  updateProgressIfUnchanged(id: string, before: PlayerProgress | undefined, next: PlayerProgress) {
    return this.mutate(id, (row) => {
      if (!isDeepStrictEqual(row.save, before)) return false;
      row.save = next;
      return true;
    });
  }
  updateEnergyIfUnchanged(id: string, before: PlayerAssets, next: PlayerAssets, opId?: string) {
    return this.mutate(id, (row) => energyPatch(row, before, next, opId));
  }
  updateAdEnergyIfUnchanged(
    id: string,
    before: PlayerAssets,
    reward: PlayerAdEnergy | undefined,
    next: PlayerAssets,
    nextReward: PlayerAdEnergy,
  ) {
    return this.mutate(id, (row) => {
      if (!isDeepStrictEqual(row.rewards?.adEnergy, reward) || !energyPatch(row, before, next)) return false;
      row.rewards = { ...row.rewards, adEnergy: nextReward };
      return true;
    });
  }
  updateRewardFieldsIfUnchanged(id: string, before: Record<string, unknown>, patch: Record<string, unknown>) {
    return this.mutate(id, (row) => {
      if (Object.entries(before).some(([k, v]) => !isDeepStrictEqual(field(row, k), v))) return false;
      patchFields(row, patch);
      return true;
    });
  }
}
