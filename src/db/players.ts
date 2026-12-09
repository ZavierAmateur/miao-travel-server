import type { LoginPlatform } from "../auth/IdentityProvider.js";
import { isMissingDocument } from "../infrastructure/persistence/CloudBaseErrors.js";
import type { CloudBaseCollectionReference } from "../infrastructure/persistence/CloudBaseDatabase.js";
export interface PlayerDoc {
  _id: string;
  platform: LoginPlatform;
  appId: string;
  openId: string;
  createdAt: number;
  lastLoginAt: number;
}
export interface PlayersStore {
  getById(id: string): Promise<PlayerDoc | undefined>;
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
  constructor(private readonly collection: CloudBaseCollectionReference) {}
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
  getById(id: string): Promise<PlayerDoc | undefined> {
    const row = this.rows.get(id);
    return Promise.resolve(row ? structuredClone(row) : undefined);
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
