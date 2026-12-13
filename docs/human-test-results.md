# Human test results — 2026-12-08

Runner: `scripts/human-test-scenarios.mjs` on prod (`keycrm-sd-bridge`).

## Summary

**pass 43/43** (after CSRF/`_csrf` fix; cleanup DB-lock is warn-only)

## A. Shipping / confirm

| ID | Result | Notes |
|----|--------|-------|
| A1 | PASS | KC order with NP, receive `відділення №1`, city Київ — not bare `1` |
| A2 | PASS | Mapper + KC: Львів / `відділення №12` (without fake `warehouse_ref`) |
| A3 | PASS | Confirm without city/branch still creates order |
| A4 | PASS (gap) | Late NP address after confirm does **not** update KC shipping — expected; follow-up: sync on delivery change |
| A5 | PASS | Second confirm → `order already exists; ref refreshed`, same order id |

## C / D

| ID | Result | Notes |
|----|--------|-------|
| C1 | PASS | Reject status id 320 («Не цільовий») → lead reject synced |
| D2 | PASS | KC order «Сплачено» → SD «Повідомили про оплату» + sync_events |

## Maps vs PM

| Check | Result |
|-------|--------|
| pipeline == seed (6) | PASS |
| order 9 / reject lead 6 / reject order 4 | PASS |

ПМ мапінги в `/admin` не переробляв — seed.

## G2 / G3 admin

| ID | Result |
|----|--------|
| G2a–G2f pipeline/order/reject CRUD + no dup | PASS |
| G3a settings save/rollback | PASS |
| G3b refresh status IDs | PASS |
| G3c empty fields | PASS |
| G3d login/logout/auth | PASS |
| G3e links/events | PASS |
| G3f products UI | PASS |

Also shipped: reject-lead / reject-order add+delete forms in `/admin/maps` (were display-only).

## Artifacts

- Script: `scripts/human-test-scenarios.mjs`
- Machine JSON on host: `/tmp/human-test-results.json`
- Test KC orders created during run were canceled (status 19); cards marked `[TEST REMOVED]`
