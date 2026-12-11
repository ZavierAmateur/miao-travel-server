# Foreground energy recovery Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans in the existing worktrees.

**Goal:** Repair idle-first-request stalls and clock-induced 5s waits, with foreground server-confirmed recovery.
**Architecture:** Isolate server clock sampling; AssetsClient owns one due read and entry intent; transport lifecycle follows measured connection A/B.
**Tech Stack:** Cocos3.8.8, WeChat wx.request, Fastify5/CloudBase.
**Spec:** docs/superpowers/specs/2026-12-10-foreground-energy-recovery.md

## Global Constraints
Use existing codex/user-system-rebuild worktrees; preserve dirty work; no new trees or main; no asset edits, coin writes, gameplay changes, data reset or automatic deploy. This latest user instruction authorizes returning recovery to foreground.

## Review Focus
Clock ahead/behind and missing/malformed headers; stale/old-account replies; duplicate clicks during GET; early unchanged response; offline/failure without fabricated recovery; idle connection reuse and POST operation identity.

### Task 1: Connection cause and transport
- [x] Compare default and close connection behavior after four idle minutes using native profile; correlate the earlier stalls with gateway/application logs. The new339ms sample has no paired app timing.
- [x] Add failing transport contract tests, implement only evidence-supported lifecycle changes, preserve request parameters/callbacks.

### Task 2: Clock and foreground admission
- [x] Run tests/ForegroundRecovery.test.mjs RED.
- [x] Implement calibrated clock, due single-flight GET, server-confirmed values, pending one-run intent, short bounded retries and HUD/entry integration.
- [x] Update superseded projection tests while retaining debit/account/failure assertions; targeted and full regressions GREEN.

### Task 3: Package and handoff
- [x] Build actual WeChat package, verify real compiled behavior and old-login/wallet/save regressions.
- [x] Create ordinary preview for user retest; record performance evidence, deployment state and remaining phone acceptance.

Verified1695 passed/2 pre-existing skips; final compiled checks passed. Ordinary QR package generation succeeded; user phone acceptance remains pending and is not marked passed.
