# Instant recovery final Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline in the existing workspaces. Do not create worktrees or deploy server code.

**Goal:** Zero-energy expiry admits a local run immediately even if GET hangs or fails, without changing other game rules.
**Architecture:** Read-only projection for display/admission; bounded background reconciliation on raw due state; existing optimistic debit sequencing.
**Tech Stack:** Cocos3.8.8, WeChat wx.request, Node24 test runner.
**Spec:** docs/superpowers/specs/2026-12-10-instant-energy-final.md

## Global Constraints
Keep existing branch/workspaces and dirty work; preserve primary-key/cache, ServerClock, Connection:close, coins stopped, run-ready debit,402 behavior and backend algorithms. No deployment/reset/card4. User selected the already-presented immediate admission approach.

## Review Focus
- GET never replies, first GET fails,401 login never resolves: no entry wait or pending HUD.
- Old GET/POST replies after debit or account switch cannot affect new state.
- Local preparation failure/retry cannot double debit or persist a display-only gain.
- Clock adjustment/overdue/full recovery produces valid integer timestamps and correct cap.
- Bounded background retry cannot turn into frame-rate request flooding or block admission.

### Task 1: Projection and admission
- [x] Write new seven failure/admission regressions and run RED against foreground code.
- [x] Project selected-owner raw state with calibrated time; remove confirmRecovery and waiting entry branch.
- [x] Background-only due reads/retries and HUD without request status; preserve debit machinery.
- [x] Targeted and full regressions GREEN; actual compiled checks updated.

### Task 2: Independent review and package
- [x] One fresh read-only reviewer with the above review focus; fix important findings.
- [x] Build a fresh ordinary WeChat preview, check compiled timeout/failure behavior, generate QR.
- [x] Record automation evidence and remaining phone acceptance; do not claim the new phone build already passed.
