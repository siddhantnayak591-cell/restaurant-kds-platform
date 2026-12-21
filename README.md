# L'Atelier Obsidian — Commercial Restaurant QR Ordering, KDS & Operations Platform

[[https://github.com/siddhantnayak591-cell/restaurant-kds-platform/actions/workflows/ci.yml/badge.svg]](https://github.com/siddhantnayak591-cell/restaurant-kds-platform/actions)

A full-stack, concurrency-safe restaurant platform combining atomic inventory locking, Redis fast-fail 86 caching, JWT RBAC security, real-time Socket.IO Kitchen Display Systems (KDS), Indian GST split-check billing, DPDP Act 2023 privacy controls, idempotent offline LAN replay, and SQL-grounded prep forecasting.

## Architecture & Completed Phases (A–H)

- **Core Concurrency Engine:** FastAPI + PostgreSQL (`asyncpg`) using deterministic row-level `SELECT ... FOR UPDATE` ingredient locking to prevent overselling and deadlocks, plus Redis `item_86:{restaurant_id}:{menu_item_id}` fast-fail keys (60s TTL set post-rollback).
- **Phase A — Security, RBAC & Ephemeral QR Sessions:** `bcrypt`-hashed staff PIN login issuing HS256 JWTs (`OWNER`, `MANAGER`, `SERVER`, `EXPO`, `CHEF`), HMAC-SHA256 signed rotating table QR links (`pin_code` in Postgres), and JWT-verified Socket.IO room guards.
- **Phase B — Migrations & Instant 86 Cache Invalidation:** Alembic schema management (`207f8d4248c4`) and `PATCH /inventory/ingredients/{id}/restock` clearing Redis `item_86:*` flags immediately on restock.
- **Phase C — Role-Based React PWA (`web/`):** React + TypeScript + Vite 8 + Tailwind CSS v4 with:
  - `/kds/:station` — Real-time station display with SLA timers and USB bump-bar shortcuts (`←/→`, `Space`, `Enter`)
  - `/server` — Atomic 2-course ordering, Course 2 Hold/Fire dispatch, and HMAC QR issuer
  - `/t/:token` — Mobile guest tasting menu with QR JWT exchange, allergen tags, and instant `409`/86 dimming
  - `/admin` — Live inventory stock management, instant 86 reset, and `p90` station bottleneck analytics
- **Phase D — Payments, Split Checks, GST Invoicing & Audit Logs:** Exact `Decimal` 5% Indian GST (`2.5% CGST` + `2.5% SGST`, SAC `996331`), dynamic 2/3/4-way split checks (`UPI`, `CARD`, `CASH`, demo Razorpay), idempotent payment recording (`Idempotency-Key`), sequential invoice numbering (`INV-2026-XXXX`), print-ready receipt view, and immutable `audit_logs`.
- **Phase E — Allergen Safety, DPDP Act 2023 & Offline LAN Queue:** Structured `allergens TEXT[]` matrix, live table allergen conflict detection, DPDP consent & Right-to-Erasure (`DELETE /safety/sessions/{id}/erase-pii`), and `localStorage` offline order queueing with idempotent replay on reconnect.
- **Phase F — SQL-Grounded AI Prep Forecasting & Owner Copilot:** `/copilot` demand forecasting (rush multiplier + safety buffer) joined against `recipe_bom` to compute raw-ingredient shortages and purchase lists, plus a deterministic Owner Operations Copilot querying live Postgres revenue, GST, `p90` bottlenecks, low stock, and DPDP audit metrics.
- **Phase G — Testing & CI:** `pytest` commercial unit/route suite (`test_commercial_suite.py`) + GitHub Actions CI running backend tests and Linux Vite production builds on every push.
- **Phase H — Containerization:** Multi-stage `backend/Dockerfile`, `web/Dockerfile` (Nginx with SPA fallback), and root `docker-compose.yml`.

## Verified Concurrency Benchmark (`benchmarks/dinner_rush.py`)

50 concurrent requests targeting a low-stock item (single-worker Uvicorn on Windows 11):

| Run | Outcomes | Total Time | Throughput | Mean Latency | p50 Latency | p90 Latency | p99 Latency |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (no Redis fast-fail) | `{201: 3, 409: 47}` | 1.188s | 42.1 req/s | 1,134.38 ms | 1,134.24 ms | 1,166.35 ms | 1,172.28 ms |
| Cold fast-fail (Run 1) | `{201: 5, 409: 45}` | 0.308s | 162.4 req/s (3.9x) | 263.08 ms | 272.28 ms (-76.0%) | 291.14 ms (-75.0%) | 298.30 ms |
| Warm Redis fast-fail (Run 2) | `{409: 50}` | 0.152s | 330.0 req/s (7.8x) | 79.77 ms (-93.0%) | 73.94 ms (-93.5%) | 138.52 ms (-88.1%) | 144.69 ms (-87.7%) |

Concurrency test (`tests/test_concurrency.py`): `1 passed in 1.19s`.  
Commercial suite (`backend/tests/test_commercial_suite.py`): `6 passed in 1.28s`.

## Quick Start (One Command via Docker Compose)

```bash
docker compose up --build