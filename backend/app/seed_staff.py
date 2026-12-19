import asyncio
import os
import sys

# Allow running directly as: python -m app.seed_staff (from backend/)
from app.auth import hash_secret
from app.db import db_state

RESTAURANT_ID = "11111111-1111-1111-1111-111111111111"

SEED_USERS = [
    ("Atelier Manager", "manager@atelier.local", "MANAGER", None, "1234"),
    ("Chef de Partie (Grill)", "grill@atelier.local", "CHEF", "GRILL", "2222"),
    ("Chef de Partie (Garde Manger)", "garde@atelier.local", "CHEF", "GARDE_MANGER", "3333"),
    ("Expo Lead", "expo@atelier.local", "EXPO", None, "4444"),
]


async def seed() -> None:
    import asyncpg

    dsn = os.getenv("DATABASE_URL")
    if not dsn:
        # Match common local docker-compose defaults if .env isn't loaded yet
        sys.exit("DATABASE_URL is not set. Run inside backend/ with your DB URL exported.")

    conn = await asyncpg.connect(dsn)
    try:
        for full_name, email, role, station_code, plain_pin in SEED_USERS:
            secret_hash = hash_secret(plain_pin)
            await conn.execute(
                """
                INSERT INTO staff_users (restaurant_id, full_name, email, role, station_code, secret_hash)
                VALUES ($1::uuid, $2, $3, $4, $5, $6)
                ON CONFLICT (restaurant_id, email) DO NOTHING
                """,
                RESTAURANT_ID,
                full_name,
                email,
                role,
                station_code,
                secret_hash,
            )
            print(f"Seeded {role:8s} | {email} (PIN: {plain_pin})")
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(seed())