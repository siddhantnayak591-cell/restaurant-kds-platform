import os
import socketio
from fastapi import HTTPException
from app.auth import decode_access_token

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

mgr = socketio.AsyncRedisManager(REDIS_URL)
sio = socketio.AsyncServer(
    async_mode="asgi",
    client_manager=mgr,
    cors_allowed_origins="*",
)


@sio.event
async def connect(sid, environ, auth):
    """
    Validate JWT during the Socket.IO handshake before allowing any events.
    Client connects with: io("http://127.0.0.1:8000", { auth: { token: "<JWT>" } })
    """
    token = auth.get("token") if isinstance(auth, dict) else None
    if not token:
        print(f"[Socket.IO] Rejected {sid}: missing auth token")
        return False

    try:
        claims = decode_access_token(token)
    except HTTPException as exc:
        print(f"[Socket.IO] Rejected {sid}: {exc.detail}")
        return False

    # Guests do not subscribe to kitchen station rooms
    if claims.get("role") == "GUEST":
        print(f"[Socket.IO] Rejected {sid}: guest role cannot join KDS socket")
        return False

    await sio.save_session(sid, claims)
    print(f"[Socket.IO] Authenticated {sid} as {claims['role']} (restaurant={claims['restaurant_id']})")
    return True


@sio.event
async def join_room(sid, data):
    """Join a tenant-isolated station or expo room based on verified JWT claims."""
    session = await sio.get_session(sid)
    restaurant_id = session.get("restaurant_id")
    role = session.get("role")
    allowed_station = session.get("station_code")

    requested_station = (data or {}).get("station_code")
    if not requested_station:
        return {"ok": False, "error": "Missing station_code"}

    # Chefs bound to a specific station cannot spy on or spoof other stations
    if role == "CHEF" and allowed_station and requested_station != allowed_station:
        return {"ok": False, "error": f"Forbidden: bound to station {allowed_station}"}

    room = f"restaurant:{restaurant_id}:station:{requested_station}"
    await sio.enter_room(sid, room)
    print(f"[Socket.IO] {sid} ({role}) joined {room}")
    return {"ok": True, "room": room}


@sio.event
async def disconnect(sid):
    print(f"[Socket.IO] Disconnected {sid}")