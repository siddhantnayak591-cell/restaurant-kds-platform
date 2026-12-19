import asyncpg
import redis.asyncio as aioredis
from contextlib import asynccontextmanager
from fastapi import FastAPI

DATABASE_URL = "postgresql://admin:devpassword@localhost:5432/restaurant_db"
REDIS_URL = "redis://localhost:6379/0"

class DatabaseState:
    pg_pool: asyncpg.Pool | None = None
    redis: aioredis.Redis | None = None

db_state = DatabaseState()

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: create reusable connection pools
    db_state.pg_pool = await asyncpg.create_pool(
        dsn=DATABASE_URL,
        min_size=5,
        max_size=20
    )
    db_state.redis = aioredis.from_url(REDIS_URL, decode_responses=True)
    yield
    # Shutdown: gracefully close pools
    if db_state.pg_pool:
        await db_state.pg_pool.close()
    if db_state.redis:
        await db_state.redis.aclose()