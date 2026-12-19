# L'Atelier Obsidian — Real-Time Restaurant Ordering, KDS & Inventory Platform

An event-driven, concurrency-safe restaurant ordering and Kitchen Display System (KDS) backend built with **FastAPI**, **PostgreSQL 16**, **Redis 7**, and **Socket.IO**. Designed around fine-dining hospitality workflows: synchronized multi-course pacing (Hold/Fire), atomic Bill-of-Materials (BOM) ingredient deduction, sub-100 ms Redis fast-fail 86ing, and live `p90` station bottleneck analytics.

> **Author:** Siddhant Nayak · GitHub: [siddhantnayak591-cell](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fsiddhantnayak591-cell)

---

## Key Features

- **Atomic BOM Inventory Deduction (Zero Overselling):** Deducts raw ingredients across `recipe_bom` inside a single PostgreSQL transaction using deterministic row-level locking (`ORDER BY id ASC FOR UPDATE`) to eliminate race conditions and deadlocks under burst traffic.
- **Redis Fast-Fail 86 Pre-Check:** Caches sold-out menu item flags (`item_86:{restaurant_id}:{menu_item_id}`, 60 s TTL) **only after an out-of-stock transaction rollback**—never at `low_threshold`, so the final valid order always succeeds—allowing subsequent rush requests to fail fast without touching PostgreSQL.
- **Idempotent Order Submission:** Redis-backed `Idempotency-Key` caching (300 s TTL) prevents duplicate orders from network retries or guest double-taps.
- **Multi-Course Hold/Fire Kitchen Routing:** Course 1 auto-fires to station-scoped Socket.IO rooms (`restaurant:{id}:station:{station_code}`), while Course 2+ stay `HELD` until triggered by the server/expo (`POST /courses/{course_id}/fire` or the **Fire Course 2 (GRILL)** control on `kds.html`).
- **Live KDS & Expo Dashboard:** Single-file WebSocket console (`frontend/kds.html`) powered by `python-socketio` + `AsyncRedisManager` for real-time ticket updates, status transitions (`QUEUED → PREPPING → READY`), and `AUTO_86_TRIGGERED` Redis Pub/Sub alerts.
- **Station Bottleneck Analytics:** `GET /analytics/stations` computes per-station average and `p90` prep durations using PostgreSQL `PERCENTILE_CONT(0.90)`.

---

## Architecture Overview

```text
Guest / Demo Console (kds.html)
        │
        ├── POST /orders (+ Idempotency-Key)
        │       ├── 1. Redis Idempotency Check (300s TTL)
        │       ├── 2. Redis Fast-Fail 86 Pre-Check (MGET item_86:*, 60s TTL)
        │       └── 3. PostgreSQL Transaction (ORDER BY id ASC FOR UPDATE)
        │               ├── Deduct recipe_bom ingredient stock atomically
        │               ├── Insert order, order_courses (C1 FIRED, C2+ HELD), station_tickets
        │               └── On remaining < 0: rollback → cache item_86:* flags in Redis
        │
        ├── POST /courses/{course_id}/fire  ──▶ Socket.IO (AsyncRedisManager) ──▶ KDS Station Rooms
        ├── PATCH /tickets/{ticket_id}/status ─▶ Expo "Plated & Ready" Notification
        └── GET /analytics/stations ───────────▶ PostgreSQL PERCENTILE_CONT(0.90) Bottleneck Report
```

---

## Tech Stack

- **Backend:** Python 3.11, FastAPI, Pydantic, `asyncpg`, `python-socketio==5.11.4`
- **Data & Messaging:** PostgreSQL 16 (Docker), Redis 7 (Docker, Pub/Sub + Socket.IO message manager)
- **Frontend (MVP Viewer):** HTML5, Vanilla JS, Socket.IO Client (`frontend/kds.html`)
- **Testing & Benchmarking:** `pytest`, custom async load script (`benchmarks/dinner_rush.py`)

---

## Concurrency & Load Benchmarks

Tested locally on Windows 11 (single-worker `uvicorn` with `--reload`, Docker Desktop PostgreSQL 16 + Redis 7) using `benchmarks/dinner_rush.py` firing **50 concurrent order requests**:

| Scenario | Status Counts | Total Time | Throughput | Mean | p50 | p90 | p99 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (no fast-fail) | `{201: 3, 409: 47}` | 1.188 s | 42.1 req/s | 1,134.38 ms | 1,134.24 ms | 1,166.35 ms | 1,172.28 ms |
| Cold fast-fail (Run 1) | `{201: 5, 409: 45}` | 0.308 s | 162.4 req/s | 263.08 ms | 272.28 ms | 291.14 ms | 298.30 ms |
| Warm Redis fast-fail (Run 2) | `{409: 50}` | 0.152 s | 330.0 req/s | 79.77 ms | 73.94 ms | 138.52 ms | 144.69 ms |

- **7.8× higher throughput** on sold-out bursts (`42.1 req/s → 330.0 req/s`; **3.9×** on the cold mixed run)
- **93.5% lower `p50` latency** (`1,134.24 ms → 73.94 ms`) and **88.1% lower `p90` latency** (`1,166.35 ms → 138.52 ms`) on warm fast-fail
- **Concurrency test:** `python -m pytest -v` (`tests/test_concurrency.py`) passed (`1 passed in 1.19s`) with zero overselling

---

## API Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Verifies PostgreSQL and Redis connectivity |
| `POST` | `/orders` | Places an order atomically; accepts `Idempotency-Key` header; returns `course_ids` for held courses |
| `POST` | `/courses/{course_id}/fire` | Releases a `HELD` course and pushes tickets to KDS station rooms |
| `PATCH` | `/tickets/{ticket_id}/status` | Advances a ticket (`QUEUED → PREPPING → READY`) and alerts Expo when a course completes |
| `GET` | `/analytics/stations` | Returns per-station `avg_prep_secs`, `p90_prep_secs`, and `bottleneck_station` |

---

## Project Structure

```text
restaurant-platform/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI + Socket.IO ASGI entrypoint & routes
│   │   ├── db.py                # asyncpg pool & Redis client lifespan
│   │   ├── realtime.py          # Socket.IO server with AsyncRedisManager
│   │   ├── schemas.py           # Pydantic request/response models
│   │   └── services/
│   │       ├── order_service.py     # Atomic BOM lock, idempotency & Redis fast-fail
│   │       ├── kitchen_service.py   # Course firing & ticket status transitions
│   │       └── analytics_service.py # p90 station bottleneck query
│   └── tests/
│       └── test_concurrency.py  # Race-condition / zero-oversell test
├── benchmarks/
│   └── dinner_rush.py           # 50-way concurrent burst benchmark
├── frontend/
│   └── kds.html                 # Live KDS, Fire Course 2 & Expo console
└── infrastructure/
    ├── docker-compose.yml       # PostgreSQL 16 + Redis 7 services
    └── init.sql                 # Schema + L'Atelier Obsidian seed data
```

---

## Local Setup & Quickstart

### 1. Start PostgreSQL & Redis
```bash
cd infrastructure
docker compose up -d
```

### 2. Activate Environment & Run API Server
```bash
conda activate restaurant-api
cd ../backend
uvicorn app.main:socket_app --reload
```
Verify health at `http://127.0.0.1:8000/health` and explore Swagger docs at `http://127.0.0.1:8000/docs`.

### 3. Open the Live KDS Console
Open `frontend/kds.html` in your browser, wait for **WebSocket: Connected**, click **Place 2-Course Order (Course 1 Fired, Course 2 Held)**, bump Course 1 on `GARDE_MANGER`, and trigger **Fire Course 2 (GRILL)**.

### 4. Run Tests & Benchmark
```bash
# In backend/
python -m pytest -v

# From repo root (run twice within 60s to measure cold vs. warm Redis fast-fail)
python benchmarks/dinner_rush.py
python benchmarks/dinner_rush.py
```

---

## 2026 Commercial Upgrade Roadmap

This MVP covers the core transactional, real-time, and analytics engine. Planned production hardening for commercial pilots includes:
1. **Security & Auth:** JWT RBAC (`OWNER`, `MANAGER`, `SERVER`, `CHEF`, `EXPO`), HMAC-SHA256 ephemeral QR table tokens, and authenticated Socket.IO handshakes.
2. **Database Ops:** Alembic migrations, restock cache invalidation for `item_86:*`, and PgBouncer + multi-worker Gunicorn tuning.
3. **Role-Based React PWA:** Dedicated `/t/:token`, `/server`, `/kds/:station` (with USB/Bluetooth bump-bar shortcuts), and `/admin` views.
4. **Payments & Compliance:** Razorpay/Stripe signed webhooks, seat-level split checks, GST invoicing (`cgst_cents` / `sgst_cents`), PIN-gated void/comp audit logs, structured allergy hard-stops, and DPDP consent controls.
5. **Async AI Add-Ons:** Pre-shift prep demand forecasting (Prophet/LightGBM) and an OLAP morning analytics copilot—kept strictly outside the deterministic ordering path.

---

## License

Built for portfolio and engineering demonstration.
