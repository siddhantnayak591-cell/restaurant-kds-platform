import asyncio
import pytest
import httpx
from app.main import app
from app.db import lifespan, db_state

RESTAURANT_ID = "11111111-1111-1111-1111-111111111111"
SESSION_ID = "22222222-2222-2222-2222-222222222222"
WAGYU_ITEM_ID = "44444444-4444-4444-4444-444444444441"
WAGYU_ING_ID = "33333333-3333-3333-3333-333333333331"

@pytest.mark.asyncio
async def test_concurrent_orders_prevent_overselling():
    async with lifespan(app):
        # Reset Wagyu stock to 400g (enough for exactly 2 orders of 200g each)
        async with db_state.pg_pool.acquire() as conn:
            await conn.execute(
                "UPDATE ingredients SET stock_qty = 400.000 WHERE id = $1",
                WAGYU_ING_ID,
            )

        order_payload = {
            "session_id": SESSION_ID,
            "restaurant_id": RESTAURANT_ID,
            "items": [
                {"menu_item_id": WAGYU_ITEM_ID, "qty": 1, "course_number": 2}
            ],
        }

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Fire 10 simultaneous orders at the exact same millisecond
            tasks = [
                client.post(
                    "/orders",
                    json=order_payload,
                    headers={"Idempotency-Key": f"race-test-{i}"},
                )
                for i in range(10)
            ]
            responses = await asyncio.gather(*tasks)

        status_codes = [r.status_code for r in responses]
        assert status_codes.count(201) == 2, f"Expected 2 successes, got {status_codes}"
        assert status_codes.count(409) == 8, f"Expected 8 conflicts, got {status_codes}"

        # Verify database stock is exactly 0.000 (never negative)
        async with db_state.pg_pool.acquire() as conn:
            final_stock = await conn.fetchval(
                "SELECT stock_qty FROM ingredients WHERE id = $1",
                WAGYU_ING_ID,
            )
        assert float(final_stock) == 0.0