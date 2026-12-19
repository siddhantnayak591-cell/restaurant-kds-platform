import socketio
from app.db import REDIS_URL

# AsyncRedisManager lets multiple FastAPI instances share rooms & broadcasts via Redis Pub/Sub
redis_mgr = socketio.AsyncRedisManager(REDIS_URL)

sio = socketio.AsyncServer(
    async_mode="asgi",
    client_manager=redis_mgr,
    cors_allowed_origins="*",
)

@sio.event
async def connect(sid, environ, auth):
    print(f"[WS] Client connected: {sid}")

@sio.event
async def join_room(sid, data):
    """
    Clients send:
      {"restaurant_id": "...", "role": "KDS_STATION", "station_code": "GRILL"}
      {"restaurant_id": "...", "role": "EXPO"}
      {"restaurant_id": "...", "role": "SERVER"}
      {"role": "GUEST", "session_id": "..."}
    """
    role = data.get("role")
    rid = data.get("restaurant_id")

    if role == "KDS_STATION" and rid and data.get("station_code"):
        room = f"restaurant:{rid}:station:{data['station_code']}"
    elif role == "EXPO" and rid:
        room = f"restaurant:{rid}:expo"
    elif role == "SERVER" and rid:
        room = f"restaurant:{rid}:servers"
    elif role == "GUEST" and data.get("session_id"):
        room = f"session:{data['session_id']}"
    else:
        await sio.emit("ERROR", {"detail": "Invalid room join payload"}, to=sid)
        return

    await sio.enter_room(sid, room)
    await sio.emit("ROOM_JOINED", {"room": room}, to=sid)
    print(f"[WS] {sid} joined {room}")

@sio.event
async def disconnect(sid):
    print(f"[WS] Client disconnected: {sid}")