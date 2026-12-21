import type { Pool } from "pg";
import { connectTestDatabase, transaction } from "./database.js";

// Keep player state in one row: wallet, retry receipts and balance commit together.
// Normalized keys keep uniqueness, pagination and rank ordering in the database.
const migrations = [
  `
 CREATE SEQUENCE player_ids AS integer MINVALUE 10000002 MAXVALUE 99999999 NO CYCLE;
 CREATE TABLE player_identities(
   identity_id text PRIMARY KEY,
   player_id integer UNIQUE NOT NULL CHECK(player_id BETWEEN 10000001 AND 99999999),
   doc jsonb NOT NULL,
   CHECK (NOT (doc ? 'openId') AND (doc->>'identityHash' ~ '^[0-9a-f]{64}$') IS TRUE),
   CHECK ((doc->>'kind'='identity' AND doc->>'_id'=identity_id AND doc->>'playerId'=player_id::text) IS TRUE)
 );
 CREATE TABLE players(
   player_id integer PRIMARY KEY REFERENCES player_identities(player_id),
   doc jsonb NOT NULL,
   CHECK (NOT (doc ? 'openId') AND (doc->>'identityHash' ~ '^[0-9a-f]{64}$') IS TRUE),
   CHECK ((doc->>'kind'='player' AND doc->>'_id'='p_'||player_id AND doc->>'playerId'=player_id::text
           AND doc->>'platform' IN ('wechat','douyin')) IS TRUE)
 );
 CREATE INDEX player_list ON players ((doc->>'platform'),player_id DESC);
 CREATE TABLE profiles(player_id integer PRIMARY KEY REFERENCES players, doc jsonb NOT NULL);
 CREATE TABLE level_leaderboard(
   player_id integer PRIMARY KEY REFERENCES players,
   platform text NOT NULL CHECK(platform IN ('wechat','douyin')),
   level integer NOT NULL, revision bigint NOT NULL, reached_at bigint NOT NULL, score_updated_at bigint NOT NULL,
   nick_name text NOT NULL, avatar_url text NOT NULL, updated_at bigint NOT NULL
 );
 CREATE INDEX platform_rank ON level_leaderboard(platform,level DESC,reached_at,player_id);
 CREATE TABLE announcements(id text PRIMARY KEY,doc jsonb NOT NULL);
 CREATE TABLE admin_users(id text PRIMARY KEY,account text UNIQUE NOT NULL,doc jsonb NOT NULL);
 CREATE TABLE admin_sessions(token_hash text PRIMARY KEY,doc jsonb NOT NULL);
 CREATE TABLE admin_audit(id text PRIMARY KEY,doc jsonb NOT NULL);
 -- The cluster grants CRUD by default. Identity and audit records are insert-only.
 REVOKE UPDATE, DELETE ON player_identities,admin_audit FROM miao_test_app;
 REVOKE DELETE ON players,profiles,level_leaderboard,admin_users,admin_sessions FROM miao_test_app;
`,
];

export async function requireSchema(pool: Pool) {
  const table = await pool.query(
    "SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='miao_migrations' AND tableowner='miao_test_migrator'",
  );
  if (!table.rowCount) throw Error("PG_SCHEMA_MISSING");
  const result = await pool.query<{ version: number }>(
    "SELECT version FROM miao_migrations ORDER BY version",
  );
  if (result.rowCount !== migrations.length || result.rows.some((r, i) => r.version !== i + 1))
    throw Error("PG_SCHEMA_VERSION_INVALID");
  // Check effective privileges, including the sequence used at first login.
  const access = await pool.query<{ ok: boolean }>(`SELECT
    coalesce(has_sequence_privilege(to_regclass('public.player_ids'),'USAGE'),false)
    AND NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('player_identities',ARRAY['SELECT','INSERT']),
        ('players',ARRAY['SELECT','INSERT','UPDATE']),
        ('profiles',ARRAY['SELECT','INSERT','UPDATE']),
        ('level_leaderboard',ARRAY['SELECT','INSERT','UPDATE']),
        ('announcements',ARRAY['SELECT','INSERT','UPDATE','DELETE']),
        ('admin_users',ARRAY['SELECT','INSERT','UPDATE']),
        ('admin_sessions',ARRAY['SELECT','INSERT','UPDATE']),
        ('admin_audit',ARRAY['SELECT','INSERT'])
      ) required(tbl,perms), unnest(perms) AS p(priv)
      WHERE has_table_privilege(to_regclass('public.'||tbl),priv) IS NOT TRUE
    ) AS ok`);
  if (!access.rows[0]?.ok) throw Error("PG_SCHEMA_GRANTS_MISSING");
}

export async function migrate(env: NodeJS.ProcessEnv) {
  const pool = await connectTestDatabase(env, "migrator");
  try {
    await transaction(pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(74120601)");
      await client.query(
        "CREATE TABLE IF NOT EXISTS miao_migrations(version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      );
      await client.query(
        "REVOKE ALL ON miao_migrations FROM miao_test_app; GRANT SELECT ON miao_migrations TO miao_test_app",
      );
      const applied = await client.query<{ version: number }>(
        "SELECT version FROM miao_migrations ORDER BY version",
      );
      if (applied.rows.some((r, i) => r.version !== i + 1 || r.version > migrations.length))
        throw Error("PG_SCHEMA_VERSION_INVALID");
      for (let i = applied.rows.length; i < migrations.length; i++) {
        await client.query(migrations[i]!);
        await client.query("INSERT INTO miao_migrations(version) VALUES($1)", [i + 1]);
      }
    });
  } finally {
    await pool.end();
  }
}
