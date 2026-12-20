from uuid import UUID
import socketio
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.auth import require_roles
from app.auth_routes import router as auth_router
from app.db import db_state, lifespan
from app.realtime import sio
from app.schemas import (
    AdvanceTicketRequest,
    CreateOrderRequest,
    FireCourseRequest,
    OrderResponse,
)
from app.services.analytics_service import get_station_bottlenecks
from app.services.kitchen_service import advance_ticket_status, fire_course
from app.services.order_service import place_order_atomic

app = FastAPI(title="Hospitality Platform API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount Phase A authentication routes (/auth/staff/login, /auth/sessions/{id}/qr, /auth/guest/exchange)
app.include_router(auth_router)

from app.inventory_routes import router as inventory_router
from app.billing_routes import router as billing_router
from app.safety_routes import router as safety_router
from app.copilot_routes import router as copilot_router
app.include_router(copilot_router)
app.include_router(safety_router)
app.include_router(billing_router)
app.include_router(inventory_router)

@app.get("/health")
async def health_check():
    try:
        async with db_state.pg_pool.acquire() as conn:
            await conn.fetchval("SELECT 1")
        await db_state.redis.ping()
        return {"status": "healthy", "postgres": "connected", "redis": "connected"}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Dependency error: {exc}")


@app.post("/orders", response_model=OrderResponse, status_code=201)
async def create_order(
    payload: CreateOrderRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user: dict = Depends(require_roles("GUEST", "SERVER", "MANAGER", "OWNER")),
):
    return await place_order_atomic(payload, idempotency_key=idempotency_key)


@app.post("/courses/{course_id}/fire")
async def fire_course_endpoint(
    course_id: UUID,
    payload: FireCourseRequest,
    user: dict = Depends(require_roles("SERVER", "EXPO", "MANAGER", "OWNER")),
):
    return await fire_course(course_id, payload.restaurant_id)


@app.patch("/tickets/{ticket_id}/status")
async def advance_ticket_endpoint(
    ticket_id: UUID,
    payload: AdvanceTicketRequest,
    user: dict = Depends(require_roles("CHEF", "EXPO", "MANAGER", "OWNER")),
):
    return await advance_ticket_status(
        ticket_id,
        payload.restaurant_id,
        payload.new_status,
    )


@app.get("/analytics/stations")
async def station_analytics(
    restaurant_id: UUID,
    lookback_days: int = 7,
    user: dict = Depends(require_roles("MANAGER", "OWNER")),
):
    return await get_station_bottlenecks(restaurant_id, lookback_days)


# Wrap FastAPI inside Socket.IO ASGI entrypoint (run with: uvicorn app.main:socket_app --reload)
socket_app = socketio.ASGIApp(sio, other_asgi_app=app)