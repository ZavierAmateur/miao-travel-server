# Player primary key Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans in existing worktrees.

**Goal:** Make playerId the unique player identifier; use hashes only for login mappings.
**Architecture:** Claim an identity mapping before creating its player; derive protected request primary key from JWT playerId.
**Tech Stack:** Fastify5, TypeScript, CloudBase, Cocos3.8.8.
**Spec:** docs/superpowers/specs/2026-12-10-player-primary-key.md

## Global Constraints
Preserve existing worktrees, branch and uncommitted work. No automatic deploy, real DB reset or unrelated commits. Energy algorithm and gameplay unchanged. User supplied the concrete design and requested implementation; proceed within this scope.

## Review Focus
Concurrent login converges; interrupted player creation reuses mapping; corrupt mappings fail; old JWT cannot redirect reads; account-specific cache and late responses stay isolated.

### Task 1: Primary keys, login and JWT
Files: src/db/players.ts, src/routes/{authRoutes,assetsRoutes,runRoutes}.ts, test/PlayerIdentityKeys.test.ts and existing contract tests.
Interfaces: getIdentityById/createIdentity for mappings; getById for p_ players; JWT playerId/platform.
- [x] Add failing behavioral tests; npm test -- test/PlayerIdentityKeys.test.ts must fail on old keys/JWT.
- [x] Implement minimum changes and adapt old fixtures, retaining behavioral assertions.
- [x] npm test, typecheck, lint and build must pass.

### Task 2: Client cache keys
Files: LoginStartup.ts, AssetsClient.ts and login/assets/cache tests.
Interfaces: identity:player-id-v2; asset platform:p_<playerId>.
- [x] Add cache isolation tests and observe RED.
- [x] Change only cache keys; run card1, assets, instant recovery and full client suite.

### Task 3: Real database and latency
Files: scripts/check-login-identity.ts, check-assets-latency.ts, related probes, verification report.
- [x] Adapt isolated probe IDs and counter without touching real player/counter.
- [x] Recheck CloudBase concurrency, unique IDs, platform isolation, repeat login, invalid JWT/mapping and cleanup.
- [x] Record paired server/e2e timing per GET before and after.
- [x] Report automated acceptance separately from pending phone revalidation. No automatic package/deploy.

## Execution record
2026-12-10: all three tasks verified. Server263/263; client1690 passed,2 existing skipped,0 failed. Typecheck/lint/build passed. Real CloudBase card1 probe passed and cleaned; before/after HTTP GET probes passed and cleaned. EnergyService byte-identical to task-start backup. No commit, deploy, real reset or new preview.

Review rulings: retire the old index entrypoint (RED/GREEN); only remove the incompatible test secondary index; no current key rotation because no data reset, with mandatory signing-key invalidation documented for any future numeric-ID reuse. Corrected probe report to one process/two app instances. Evidence: docs/verification/2026-12-10-player-primary-key.md and outputs/player-primary-key-20261210.
