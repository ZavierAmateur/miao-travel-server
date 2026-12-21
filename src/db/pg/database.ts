import { readFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";

export async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

// Only the empty and imported test databases are allowed. No implicit libpq defaults.
export async function connectTestDatabase(env: NodeJS.ProcessEnv, mode: "app" | "migrator" | "console") {
  const user = "miao_test_" + mode;
  const database = env.PGDATABASE;
  const host = env.PGHOST?.trim();
  const port = Number(env.PGPORT ?? 5432);
  if (
    env.APP_ENV !== "test" ||
    env.PERSISTENCE_DRIVER !== "postgres" ||
    (database !== "miao_test_empty" && database !== "miao_test_import") ||
    env.PGUSER !== user
  )
    throw Error("PG_TARGET_INVALID");
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !env.PGPASSWORD_FILE)
    throw Error("PG_CONFIG_INVALID");
  const password = readFileSync(env.PGPASSWORD_FILE, "utf8").trim();
  if (!password) throw Error("PG_PASSWORD_EMPTY");
  const pool = new Pool({
    host,
    port,
    user,
    database,
    password,
    max: mode === "app" ? 10 : mode === "console" ? 4 : 1,
    connectionTimeoutMillis: 4000,
    statement_timeout: mode === "migrator" ? 30000 : 5000,
    idle_in_transaction_session_timeout: 10000,
    options: mode === "console" ? "-c search_path=miao_console,public" : "-c search_path=public",
    application_name: "miao-travel-test-" + mode,
  });
  pool.on("error", () => console.error("MIAO_PG_IDLE_CONNECTION_LOST"));
  try {
    const result = await pool.query(
      `SELECT 1 FROM pg_roles WHERE rolname=current_user
      AND current_user=$1 AND session_user=$1 AND current_database()=$2
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND has_schema_privilege('public','CREATE')=$3
      AND NOT has_database_privilege(current_database(),'CREATE')`,
      [user, database, mode === "migrator"],
    );
    if (result.rowCount !== 1) throw Error("PG_TARGET_INVALID");
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}
