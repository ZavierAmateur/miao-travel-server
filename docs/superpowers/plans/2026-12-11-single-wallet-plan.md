# Single wallet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** One authoritative assets.coins, unified credit/debit, single-device offline reconciliation and lightweight admin.

**Architecture:** Single-player CAS WalletService with revision and stop-and-wait clientSeq/last receipt. Signup/admin preserve client receipt. Legacy counters migrate once with frozen watermark; existing local atomic card-pack delivery is reused.

**Tech Stack:** TypeScript/Fastify/CloudBase HTTP, Cocos3.8.8/FairyGUI, Vue3/Vitest.

**Spec:** docs/superpowers/specs/2026-12-11-single-wallet-design.md (task cwd mirror work/single-wallet-contract.md)

## Global Constraints

- One coins balance; single device only, no multi-device merge/kick.
- Existing 3 codex/user-system-rebuild worktrees, no commit/push/main merge; preserve other dirty files.
- Only test deployment; no player cache reset or SVN/Apache/production change; credentials private.

## Review Focus

- Committed head before ACK then GET/sign/admin: no duplicated projection or lost unsent tail.
- Paid pack before local commit or queue-finalization crash: one recoverable delivery.
- Cutover/legacy partial ACK: equal balance migration, only remaining earnings, old writes refused.
- SDK resolved errors/CAS contention: fail closed, no partial business commit or false success.
- Owner/date/version changes: no late cross-owner callback or old-day purchase/claim.

### Task 1: Server wallet/protocol/migration/purchase

**Files:** src/domain/gold/*, src/db/players.ts, src/domain/rewards/RewardAssetsService.ts, src/admin/RebuildAdmin{Assets,Players,Routes}.ts, src/routes/{assetsRoutes,runRoutes}.ts, src/{server,loginApp}.ts, relevant tests and migration helper.

**Interfaces:** Exact spec schema/wire/catalog -> WalletService, v2 GET/apply/sign, single-coin admin DTO, idempotent migration dry-run/helper.

- [ ] RED behavior tests per spec before implementation.
- [ ] Implement one CAS mutation, snapshot/receipt/seq/owner validation and old protocol gate.
- [ ] Connect sign/admin/SKUs, preserve noncoin fields/audits, implement migration/remove.
- [ ] Exercise concurrency, SDK failure, replay, dates/prices/limits, migration idempotence.
- [ ] Full test/typecheck/lint/build/diff; report, no deployment or commit.

### Task 2: Client queue/upgrade/consumers

**Files:** net/{GoldClient,AssetsClient,AssetProtocol,SevenSignClient}.ts, bootstrap/startup/LoginStartup.ts, player/{PlayerService,PlayerRewardService,PlayerState}.ts, shop/ShopActivity.ts, addProp/AddPropWindow.ts and narrow necessary consumers/tests/meta.

**Interfaces:** Exact v2 wire -> one durable sender/mirror/retry, account-safe purchase callback, native version header.

- [ ] RED queue/GET-ACK/legacy/purchase crash/reward+spend cases.
- [ ] v2 FIFO and shared snapshot application; preserve v1 evidence.
- [ ] Wire sign/startup, remove active split/offset/max-target behavior.
- [ ] Connect actual rewards/GM/shop and atomic local delivery/owner guard; retain unrelated behavior.
- [ ] Full Node24, Cocos type baseline delta, diff/report; no build/deploy/commit.

### Task 3: Admin single wallet

**Files:** src/api/adminRebuild.ts/spec, src/views/PlayerDetailView.vue/spec, PlayersView if old DTO reference.

**Interfaces:** assets.coins=balance, walletRevision metadata; existing adjustment contract/opId retry/route isolation, coordinate extra wallet version guard with server.

- [ ] RED contract/visible balance tests when changing behavior.
- [ ] Only coins in DTO/UI, retain other assets and safe retries.
- [ ] Full test/type/lint/test build/diff, report; no deploy/commit.

### Task 4: Independent review

- [ ] Cross-repo contract, all Review Focus crash/concurrency cases and migration.
- [ ] Fix all Important/Critical, rerun their reproductions, update ledger.

### Task 5: Root integration/deployment

- [ ] Read real deployment/DB; private backup, per-player dry-run and writer cutover.
- [ ] Secret-free bundles; update two test APIs/static web, preserve capacities/env/SVN.
- [ ] Idempotent migration, equal balance/other-field preservation, old writers refused.
- [ ] Owned probes and browser: admin credit -> game/sign -> true pack purchase -> debit -> retries/legacy; clean probes.
- [ ] Exact source snapshots, actual Cocos build via original script adapter if needed; compiled tests and ordinary QR preview.
- [ ] Report changed behavior, tests/migration/device pending and simple user steps.
