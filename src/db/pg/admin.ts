import type { Pool, PoolClient } from "pg";
import { AdminAuthService, type AdminAuthServiceOptions } from "../../domain/admin/AdminAuthService.js";
import type { AdminSession, AdminUser } from "../../domain/admin/AdminModels.js";
import type { Announcement } from "../../domain/announcement/Announcement.js";
import type { AnnouncementRepository } from "../../domain/announcement/AnnouncementRepository.js";
import { transaction } from "./database.js";

export function pgAdminRepositories(db: Pool | PoolClient): AdminAuthServiceOptions {
  return {
    users: {
      async findByAccount(account) {
        return (await db.query<{ doc: AdminUser }>("SELECT doc FROM admin_users WHERE account=$1", [account]))
          .rows[0]?.doc;
      },
      async findById(id) {
        return (await db.query<{ doc: AdminUser }>("SELECT doc FROM admin_users WHERE id=$1", [id])).rows[0]
          ?.doc;
      },
      async save(user) {
        // A late login must never restore a disabled role or an older password.
        await db.query(
          `INSERT INTO admin_users AS u(id,account,doc) VALUES($1,$2,$3)
        ON CONFLICT(id) DO UPDATE SET doc=u.doc || jsonb_build_object(
         'lastLoginAt',excluded.doc->'lastLoginAt','updatedAt',excluded.doc->'updatedAt')
        WHERE excluded.doc ? 'lastLoginAt'`,
          [user.id, user.account, user],
        );
      },
    },
    sessions: {
      async findByTokenHash(hash) {
        return (
          await db.query<{ doc: AdminSession }>("SELECT doc FROM admin_sessions WHERE token_hash=$1", [hash])
        ).rows[0]?.doc;
      },
      async save(session) {
        if (session.revokedAt !== undefined) {
          await db.query("UPDATE admin_sessions SET doc=$2 WHERE token_hash=$1", [
            session.tokenHash,
            session,
          ]);
        } else
          await db.query("INSERT INTO admin_sessions(token_hash,doc) VALUES($1,$2)", [
            session.tokenHash,
            session,
          ]);
      },
    },
    audits: {
      async has(id) {
        return (await db.query("SELECT 1 FROM admin_audit WHERE id=$1", [id])).rowCount === 1;
      },
      async append(log) {
        await db.query("INSERT INTO admin_audit(id,doc) VALUES($1,$2) ON CONFLICT(id) DO NOTHING", [
          log.id,
          log,
        ]);
      },
    },
  };
}

export class PgAdminAuth extends AdminAuthService {
  constructor(private readonly pool: Pool) {
    super(pgAdminRepositories(pool));
  }
  override login(...args: Parameters<AdminAuthService["login"]>) {
    return transaction(this.pool, (client) =>
      new AdminAuthService(pgAdminRepositories(client)).login(...args),
    );
  }
  override logout(...args: Parameters<AdminAuthService["logout"]>) {
    return transaction(this.pool, (client) =>
      new AdminAuthService(pgAdminRepositories(client)).logout(...args),
    );
  }
}

export class PgAnnouncements implements AnnouncementRepository {
  constructor(private readonly pool: Pool) {}
  async findById(id: string) {
    return (await this.pool.query<{ doc: Announcement }>("SELECT doc FROM announcements WHERE id=$1", [id]))
      .rows[0]?.doc;
  }
  async listAll() {
    return (await this.pool.query<{ doc: Announcement }>("SELECT doc FROM announcements")).rows.map(
      (r) => r.doc,
    );
  }
  async save(doc: Announcement) {
    await this.pool.query(
      "INSERT INTO announcements(id,doc) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc",
      [doc.id, doc],
    );
  }
  async delete(id: string) {
    await this.pool.query("DELETE FROM announcements WHERE id=$1", [id]);
  }
}
