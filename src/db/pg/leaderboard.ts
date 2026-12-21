import type { Pool } from "pg";
import type { ProfileDoc, ProfilesStore } from "../profiles.js";
import type {
  LevelLeaderboardEntry,
  LevelLeaderboardListQuery,
  UpsertLevelScoreCommand,
} from "../../domain/leaderboard/LevelLeaderboard.js";
import type { LevelLeaderboardRepository } from "../../domain/leaderboard/LevelLeaderboardRepository.js";

export class PgProfiles implements ProfilesStore {
  constructor(private readonly pool: Pool) {}
  async get(id: string) {
    const r = await this.pool.query<{ doc: ProfileDoc }>("SELECT doc FROM profiles WHERE player_id=$1", [id]);
    return r.rows[0]?.doc;
  }
  async put(id: string, profile: ProfileDoc) {
    await this.pool.query(
      `INSERT INTO profiles(player_id,doc) VALUES($1,$2)
    ON CONFLICT(player_id) DO UPDATE SET doc=excluded.doc
    WHERE (profiles.doc->>'updatedAt')::bigint <= (excluded.doc->>'updatedAt')::bigint`,
      [id, profile],
    );
  }
}

// Prefer the authoritative profile even if a score projection finished after a profile change.
const scores = `SELECT l.player_id::text AS "playerId", l.platform, l.level, l.revision::float8,
   l.reached_at::float8 AS "reachedAt", l.score_updated_at::float8 AS "scoreUpdatedAt",
   greatest(l.updated_at,(p.doc->>'updatedAt')::bigint)::float8 AS "updatedAt",
   coalesce(p.doc->>'nickName',l.nick_name) AS "nickName",
   coalesce(p.doc->>'avatarUrl',l.avatar_url) AS "avatarUrl"
 FROM level_leaderboard l LEFT JOIN profiles p USING(player_id)`;
type Score = LevelLeaderboardEntry & { revision: number };
function present({ revision, ...entry }: Score): LevelLeaderboardEntry {
  return revision ? { ...entry, progressRevision: revision } : entry;
}
export class PgLeaderboard implements LevelLeaderboardRepository {
  constructor(private readonly pool: Pool) {}
  async findByPlayerId(id: string) {
    const r = await this.pool.query<Score>(scores + " WHERE l.player_id=$1", [id]);
    return r.rows[0] && present(r.rows[0]);
  }
  async upsertScore(c: UpsertLevelScoreCommand) {
    // Compare (revision, level) atomically so an old async projection cannot undo a reset.
    await this.pool.query(
      `INSERT INTO level_leaderboard AS l
     (player_id,platform,level,revision,reached_at,score_updated_at,nick_name,avatar_url,updated_at)
     VALUES($1,$2,$3,$4,$5,$5,$6,$7,$5)
     ON CONFLICT(player_id) DO UPDATE SET level=excluded.level,revision=excluded.revision,
       reached_at=excluded.reached_at,score_updated_at=excluded.score_updated_at,
       updated_at=greatest(l.updated_at,excluded.updated_at)
     WHERE l.platform=excluded.platform AND (l.revision,l.level)<(excluded.revision,excluded.level)`,
      [c.playerId, c.platform, c.level, c.progressRevision ?? 0, c.updatedAt, c.nickName, c.avatarUrl],
    );
    const saved = await this.findByPlayerId(c.playerId);
    if (!saved || saved.platform !== c.platform) throw Error("LEADERBOARD_PLATFORM_INVALID");
    return saved;
  }
  async updateProfile(id: string, p: ProfileDoc) {
    await this.pool.query(
      `UPDATE level_leaderboard SET nick_name=$2,avatar_url=$3,
      updated_at=greatest(updated_at,$4) WHERE player_id=$1`,
      [id, p.nickName, p.avatarUrl, p.updatedAt],
    );
  }
  async list(q: LevelLeaderboardListQuery) {
    const result = await this.pool.query<Score & { rank: number }>(
      `
    WITH scores AS (${scores} WHERE $1::text IS NULL OR l.platform=$1),
    ranked AS (SELECT scores.*,row_number() OVER(ORDER BY level DESC,"reachedAt","playerId")::int AS rank FROM scores)
    SELECT * FROM ranked WHERE ($2::text IS NULL OR "playerId"=$2)
       AND ($3::text IS NULL OR strpos(lower("nickName"),lower($3))>0)
    ORDER BY rank LIMIT $4 OFFSET $5`,
      [q.platform, q.playerId, q.nickName, q.limit, q.offset],
    );
    return result.rows.map(({ rank, ...entry }) => ({ rank, entry: present(entry) }));
  }
}
