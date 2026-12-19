import json
from collections import defaultdict
from fastapi import HTTPException
from app.db import db_state
from app.realtime import sio
from app.schemas import CreateOrderRequest, OrderResponse

FAST_FAIL_TTL_SECONDS = 60


async def place_order_atomic(
    payload: CreateOrderRequest,
    idempotency_key: str | None = None,
) -> OrderResponse:
    # 1. Idempotency check in Redis (prevents double-tap duplicate orders)
    if idempotency_key:
        cached = await db_state.redis.get(f"idemp:{idempotency_key}")
        if cached:
            return OrderResponse(**json.loads(cached))

    menu_ids = list({str(item.menu_item_id) for item in payload.items})

    # 1b. Redis Fast-Fail 86 Pre-Check (avoids Postgres pool & FOR UPDATE lock queue)
    fast_fail_keys = [f"item_86:{payload.restaurant_id}:{mid}" for mid in menu_ids]
    flags = await db_state.redis.mget(fast_fail_keys)
    for mid, flag in zip(menu_ids, flags):
        if flag == "1":
            raise HTTPException(
                status_code=409,
                detail=f"FAST_FAIL_86:{mid}",
            )

    out_of_stock_items: list[str] = []
    insufficient_ing_name: str | None = None

    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            # 2. Validate active table session
            session_ok = await conn.fetchval(
                """
                SELECT 1 FROM table_sessions
                WHERE id = $1 AND restaurant_id = $2 AND status = 'ACTIVE'
                """,
                str(payload.session_id),
                str(payload.restaurant_id),
            )
            if not session_ok:
                raise HTTPException(status_code=404, detail="Active table session not found")

            # 3. Fetch menu metadata (station routing & names)
            menu_rows = await conn.fetch(
                """
                SELECT id, name, station_code, is_available
                FROM menu_items
                WHERE id = ANY($1::uuid[]) AND restaurant_id = $2
                """,
                menu_ids,
                str(payload.restaurant_id),
            )
            menu_map = {str(r["id"]): r for r in menu_rows}
            for item in payload.items:
                m = menu_map.get(str(item.menu_item_id))
                if not m:
                    raise HTTPException(status_code=404, detail=f"Menu item {item.menu_item_id} not found")
                if not m["is_available"]:
                    raise HTTPException(status_code=409, detail=f"ITEM_86D:{m['name']}")

            # 4. Aggregate required raw ingredients from recipe_bom
            bom_rows = await conn.fetch(
                """
                SELECT menu_item_id, ingredient_id, qty_required
                FROM recipe_bom
                WHERE menu_item_id = ANY($1::uuid[])
                ORDER BY ingredient_id ASC
                """,
                menu_ids,
            )
            required_ing: dict[str, float] = defaultdict(float)
            ing_to_menu_ids: dict[str, set[str]] = defaultdict(set)
            for item in payload.items:
                for bom in bom_rows:
                    if str(bom["menu_item_id"]) == str(item.menu_item_id):
                        ing_id = str(bom["ingredient_id"])
                        required_ing[ing_id] += float(bom["qty_required"]) * item.qty
                        ing_to_menu_ids[ing_id].add(str(item.menu_item_id))

            # 5. Lock ingredient rows deterministically (prevents deadlocks & overselling)
            auto_86_names: list[str] = []
            if required_ing:
                sorted_ing_ids = sorted(required_ing.keys())
                stock_rows = await conn.fetch(
                    """
                    SELECT id, name, stock_qty, low_threshold
                    FROM ingredients
                    WHERE id = ANY($1::uuid[])
                    ORDER BY id ASC
                    FOR UPDATE
                    """,
                    sorted_ing_ids,
                )
                for ing in stock_rows:
                    ing_id = str(ing["id"])
                    needed = required_ing[ing_id]
                    remaining = float(ing["stock_qty"]) - needed
                    if remaining < 0:
                        # Record items to flag in Redis AFTER rollback/exit
                        out_of_stock_items.extend(ing_to_menu_ids.get(ing_id, set()))
                        insufficient_ing_name = ing["name"]
                        break
                    await conn.execute(
                        "UPDATE ingredients SET stock_qty = $1 WHERE id = $2",
                        remaining,
                        ing["id"],
                    )
                    if remaining <= float(ing["low_threshold"]):
                        auto_86_names.append(ing["name"])

                if insufficient_ing_name is not None:
                    # Force transaction rollback cleanly by raising
                    raise _OutOfStockRollback(insufficient_ing_name)

            # 6. Insert Order, Courses (Course 1 = FIRED, Course 2+ = HELD), and Station Tickets
            order_id = await conn.fetchval(
                """
                INSERT INTO orders (session_id, restaurant_id, status)
                VALUES ($1, $2, 'CONFIRMED')
                RETURNING id
                """,
                str(payload.session_id),
                str(payload.restaurant_id),
            )

            courses_seen: dict[int, str] = {}
            station_buckets: dict[tuple[int, str], list[dict]] = defaultdict(list)
            ticket_ids: dict[tuple[int, str], str] = {}

            for item in payload.items:
                m = menu_map[str(item.menu_item_id)]
                if item.course_number not in courses_seen:
                    c_status = "FIRED" if item.course_number == 1 else "HELD"
                    course_id = await conn.fetchval(
                        """
                        INSERT INTO order_courses (order_id, course_number, status, fired_at)
                        VALUES ($1, $2, $3::varchar, CASE WHEN $3::varchar = 'FIRED' THEN NOW() ELSE NULL END)
                        RETURNING id
                        """,
                        order_id,
                        item.course_number,
                        c_status,
                    )
                    courses_seen[item.course_number] = str(course_id)

                station_buckets[(item.course_number, m["station_code"])].append({
                    "name": m["name"],
                    "qty": item.qty,
                    "modifiers": item.modifiers,
                })

            for (course_num, station_code), bucket_items in station_buckets.items():
                t_id = await conn.fetchval(
                    """
                    INSERT INTO station_tickets (course_id, station_code, items_json, status)
                    VALUES ($1, $2, $3::jsonb, 'QUEUED')
                    RETURNING id
                    """,
                    courses_seen[course_num],
                    station_code,
                    json.dumps(bucket_items),
                )
                ticket_ids[(course_num, station_code)] = str(t_id)

    # 7. Outside transaction: broadcast Auto-86, emit Course 1 tickets, & cache idempotency result
    if auto_86_names:
        await db_state.redis.publish(
            f"restaurant:{payload.restaurant_id}:inventory",
            json.dumps({"type": "AUTO_86_TRIGGERED", "ingredients": auto_86_names}),
        )

    for (course_num, station_code), bucket_items in station_buckets.items():
        if course_num == 1:
            await sio.emit(
                "TICKET_FIRED",
                {
                    "ticket_id": ticket_ids[(course_num, station_code)],
                    "course_id": courses_seen[course_num],
                    "course_number": course_num,
                    "station_code": station_code,
                    "items": bucket_items,
                },
                room=f"restaurant:{payload.restaurant_id}:station:{station_code}",
            )

    result = OrderResponse(
        order_id=order_id,
        status="CONFIRMED",
        courses_created=len(courses_seen),
        tickets_created=len(station_buckets),
        auto_86_ingredients=auto_86_names,
        course_ids=courses_seen,
    )
    if idempotency_key:
        await db_state.redis.set(f"idemp:{idempotency_key}", result.model_dump_json(), ex=300)
    return result


class _OutOfStockRollback(Exception):
    def __init__(self, ingredient_name: str):
        self.ingredient_name = ingredient_name


# Wrap public function to cache 86 flags in Redis after rollback completes
_place_order_core = place_order_atomic


async def place_order_atomic(
    payload: CreateOrderRequest,
    idempotency_key: str | None = None,
) -> OrderResponse:
    try:
        return await _place_order_core(payload, idempotency_key=idempotency_key)
    except _OutOfStockRollback as exc:
        # Cache menu-item 86 flags briefly so subsequent rush requests fast-fail in <5ms
        async with db_state.pg_pool.acquire() as conn:
            affected = await conn.fetch(
                """
                SELECT DISTINCT rb.menu_item_id
                FROM recipe_bom rb
                JOIN ingredients i ON i.id = rb.ingredient_id
                WHERE i.restaurant_id = $1::uuid AND i.name = $2::varchar
                """,
                str(payload.restaurant_id),
                exc.ingredient_name,
            )
        if affected:
            pipe = db_state.redis.pipeline()
            for row in affected:
                pipe.set(
                    f"item_86:{payload.restaurant_id}:{row['menu_item_id']}",
                    "1",
                    ex=FAST_FAIL_TTL_SECONDS,
                )
            await pipe.execute()
        raise HTTPException(
            status_code=409,
            detail=f"INSUFFICIENT_STOCK:{exc.ingredient_name}",
        )