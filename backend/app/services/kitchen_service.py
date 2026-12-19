import json
from uuid import UUID
from fastapi import HTTPException
from app.db import db_state
from app.realtime import sio

ALLOWED_TICKET_TRANSITIONS = {
    "QUEUED": "PREPPING",
    "PREPPING": "READY",
}

async def fire_course(course_id: UUID, restaurant_id: UUID) -> dict:
    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            # Atomic FSM guard: only transitions if currently HELD
            course = await conn.fetchrow(
                """
                UPDATE order_courses oc
                SET status = 'FIRED', fired_at = NOW()
                FROM orders o
                WHERE oc.id = $1::uuid
                  AND oc.order_id = o.id
                  AND o.restaurant_id = $2::uuid
                  AND oc.status = 'HELD'
                RETURNING oc.id, oc.order_id, oc.course_number, oc.fired_at
                """,
                str(course_id),
                str(restaurant_id),
            )
            if not course:
                raise HTTPException(
                    status_code=409,
                    detail="Course not found or not in HELD state",
                )

            tickets = await conn.fetch(
                """
                SELECT id, station_code, items_json, status
                FROM station_tickets
                WHERE course_id = $1::uuid
                """,
                str(course_id),
            )

    # Emit AFTER transaction commits
    for t in tickets:
        payload = {
            "ticket_id": str(t["id"]),
            "course_id": str(course["id"]),
            "course_number": course["course_number"],
            "station_code": t["station_code"],
            "items": json.loads(t["items_json"]),
            "fired_at": course["fired_at"].isoformat(),
        }
        await sio.emit(
            "TICKET_FIRED",
            payload,
            room=f"restaurant:{restaurant_id}:station:{t['station_code']}",
        )
        await sio.emit(
            "EXPO_COURSE_FIRED",
            payload,
            room=f"restaurant:{restaurant_id}:expo",
        )

    return {
        "course_id": str(course["id"]),
        "status": "FIRED",
        "tickets_dispatched": len(tickets),
    }


async def advance_ticket_status(ticket_id: UUID, new_status: str, restaurant_id: UUID) -> dict:
    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            ticket = await conn.fetchrow(
                """
                SELECT st.id, st.course_id, st.station_code, st.status
                FROM station_tickets st
                JOIN order_courses oc ON st.course_id = oc.id
                JOIN orders o ON oc.order_id = o.id
                WHERE st.id = $1::uuid AND o.restaurant_id = $2::uuid
                FOR UPDATE OF st
                """,
                str(ticket_id),
                str(restaurant_id),
            )
            if not ticket:
                raise HTTPException(status_code=404, detail="Ticket not found")

            expected = ALLOWED_TICKET_TRANSITIONS.get(ticket["status"])
            if new_status != expected:
                raise HTTPException(
                    status_code=409,
                    detail=f"Invalid transition: {ticket['status']} -> {new_status}",
                )

            # Stamp started_at / completed_at for Slice 4 p90 analytics
            if new_status == "PREPPING":
                await conn.execute(
                    "UPDATE station_tickets SET status = 'PREPPING', started_at = NOW() WHERE id = $1::uuid",
                    str(ticket_id),
                )
            else:
                await conn.execute(
                    "UPDATE station_tickets SET status = 'READY', completed_at = NOW() WHERE id = $1::uuid",
                    str(ticket_id),
                )

            # Check if ALL stations for this course are now READY
            course_ready = False
            if new_status == "READY":
                remaining = await conn.fetchval(
                    """
                    SELECT COUNT(*) FROM station_tickets
                    WHERE course_id = $1::uuid AND status != 'READY'
                    """,
                    str(ticket["course_id"]),
                )
                if remaining == 0:
                    await conn.execute(
                        "UPDATE order_courses SET status = 'PLATED' WHERE id = $1::uuid",
                        str(ticket["course_id"]),
                    )
                    course_ready = True

    event_payload = {
        "ticket_id": str(ticket_id),
        "course_id": str(ticket["course_id"]),
        "station_code": ticket["station_code"],
        "status": new_status,
    }
    await sio.emit(
        "TICKET_UPDATED",
        event_payload,
        room=f"restaurant:{restaurant_id}:expo",
    )

    if course_ready:
        ready_msg = {"course_id": str(ticket["course_id"]), "status": "PLATED"}
        await sio.emit("COURSE_READY_TO_SERVE", ready_msg, room=f"restaurant:{restaurant_id}:expo")
        await sio.emit("COURSE_READY_TO_SERVE", ready_msg, room=f"restaurant:{restaurant_id}:servers")

    return {**event_payload, "course_ready_to_serve": course_ready}