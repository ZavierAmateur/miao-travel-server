# Player primary key and identity mapping

User-authorized design (2026-12-10): playerId is the unique eight-digit user ID. Player _id is p_<playerId>; platform identity mapping _id is i_<sha256([platform,appId,openId])>. Both business document types share rebuild_miao_players, alongside the existing counter. Reserve 10000001; ordinary accounts start at 10000002. No legacy migration required.

Login: verify platform code; read mapping by primary key; claim mapping if absent, then read/create its player by primary key. Concurrent claims converge on one mapping and player; retry after interrupted creation reuses the claim. Reject mismatched documents. JWT carries playerId/platform/iat/exp, no hash. Assets/start read getById(p_ + JWT playerId).

Only change IDs, login ordering, JWT payload and client cache keys. Preserve existing uncommitted work, energy algorithms, gameplay and disabled coin writes. No automatic deployment, database clearing, branch/worktree switch, or committing unrelated changes. Client identity cache key is versioned; assets use platform:p_playerId; gameplay save namespace stays unchanged.

Validation: RED/GREEN tests; login card 1 server/client automation and actual CloudBase probes using isolated temporary IDs and counter with cleanup. Same-machine HTTP server plus real CloudBase benchmark records server processing and full round-trip duration for each GET, before/after, stable and due reads separately. Phone acceptance remains distinct.

## Document kinds (2026-12-10 audit)

Player documents require kind="player"; mappings use kind="identity". Any playerId field predicate against rebuild_miao_players must also contain kind="player". Primary-key gameplay reads remain p_<playerId> lookups. Independent legacy players/profile/save/leaderboard collections are not mixed with identity mappings and are not changed by this rule. The audit found and fixed three probe omissions; a fourth filtered query now verifies the mixed real database case.

## Cutover conditions
The real rebuild test collection had a non-sparse playerId_platform_unique index. It conflicts with identity/player documents sharing playerId, and null counter rows. Remove only this obsolete secondary index; retain _id and other indexes. Retire ensure-player-index.ts so --apply fails locally before cloud access.

No database reset or key change is performed in this task. If data is cleared and IDs are reused for different users, rotate JWT_SECRET and fully retire old signing keys/instances before admitting the new accounts. Merely changing the cache key cannot invalidate a valid old token, including historical playerId-only tokens. An isolated app test verifies old tokens are rejected by both endpoints after a reset plus signing-key rotation.
