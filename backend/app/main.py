from app.services.analytics_service import get_station_bottlenecks
from uuid import UUID
import socketio
from fastapi import FastAPI, Header, HTTPException
from app.db import lifespan, db_state
from app.realtime import sio
from app.schemas import (
    CreateOrderRequest,
    OrderResponse,
    FireCourseRequest,
    AdvanceTicketRequest,
)
from app.services.order_service import place_order_atomic
from app.services.kitchen_service import fire_course, advance_ticket_status

app = FastAPI(title="Hospitality Platform API", lifespan=lifespan)

from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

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
):
    return await place_order_atomic(payload, idempotency_key=idempotency_key)

@app.post("/courses/{course_id}/fire")
async def fire_course_endpoint(course_id: UUID, body: FireCourseRequest):
    return await fire_course(course_id, body.restaurant_id)

@app.patch("/tickets/{ticket_id}/status")
async def advance_ticket_endpoint(ticket_id: UUID, body: AdvanceTicketRequest):
    return await advance_ticket_status(ticket_id, body.new_status, body.restaurant_id)

@app.get("/analytics/stations")
async def station_analytics_endpoint(restaurant_id: UUID, lookback_days: int = 7):
    return await get_station_bottlenecks(restaurant_id, lookback_days=lookback_days)

# Wrap FastAPI inside Socket.IO ASGIApp (serves both HTTP and WebSockets on port 8000)
socket_app = socketio.ASGIApp(sio, other_asgi_app=app)