import json
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.auth import require_roles
from app.db import db_state

router = APIRouter(prefix="/inventory", tags=["inventory"])


class RestockRequest(BaseModel):
    new_stock_qty: float = Field(..., ge=0, description="Updated total quantity on hand")


class RestockResponse(BaseModel):
    ingredient_id: str
    ingredient_name: str
    new_stock_qty: float
    cleared_86_keys: list[str]
    affected_menu_items: list[str]


@router.get("/ingredients")
async def list_ingredients(
    user: dict = Depends(require_roles("OWNER", "MANAGER", "CHEF", "EXPO")),
):
    """List current ingredient stock levels and low-stock status for the user's restaurant."""
    async with db_state.pg_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, name, unit, stock_qty, low_threshold
            FROM ingredients
            WHERE restaurant_id = $1::uuid
            ORDER BY name ASC
            """,
            user["restaurant_id"],
        )
    return {
        "restaurant_id": user["restaurant_id"],
        "ingredients": [
            {
                "id": str(r["id"]),
                "name": r["name"],
                "unit": r["unit"],
                "stock_qty": float(r["stock_qty"]),
                "low_threshold": float(r["low_threshold"]),
                "is_low": float(r["stock_qty"]) <= float(r["low_threshold"]),
            }
            for r in rows
        ],
    }


@router.patch("/ingredients/{ingredient_id}/restock", response_model=RestockResponse)
async def restock_ingredient(
    ingredient_id: UUID,
    payload: RestockRequest,
    user: dict = Depends(require_roles("OWNER", "MANAGER")),
):
    """
    Update ingredient stock_qty in PostgreSQL and immediately invalidate
    all affected item_86:{restaurant_id}:{menu_item_id} fast-fail flags in Redis.
    """
    restaurant_id = user["restaurant_id"]

    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            ing = await conn.fetchrow(
                """
                UPDATE ingredients
                SET stock_qty = $1
                WHERE id = $2::uuid AND restaurant_id = $3::uuid
                RETURNING id, name, stock_qty
                """,
                payload.new_stock_qty,
                str(ingredient_id),
                restaurant_id,
            )
            if not ing:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Ingredient not found for this restaurant",
                )

            affected_rows = await conn.fetch(
                """
                SELECT DISTINCT rb.menu_item_id, m.name AS menu_item_name
                FROM recipe_bom rb
                JOIN menu_items m ON m.id = rb.menu_item_id
                WHERE rb.ingredient_id = $1::uuid AND m.restaurant_id = $2::uuid
                """,
                str(ingredient_id),
                restaurant_id,
            )

    # Clear Redis fast-fail 86 keys immediately so guests don't wait for the 60s TTL
    cleared_keys = [
        f"item_86:{restaurant_id}:{row['menu_item_id']}" for row in affected_rows
    ]
    if cleared_keys:
        await db_state.redis.delete(*cleared_keys)

    affected_names = [row["menu_item_name"] for row in affected_rows]
    await db_state.redis.publish(
        f"restaurant:{restaurant_id}:inventory",
        json.dumps({
            "type": "INGREDIENT_RESTOCKED",
            "ingredient_id": str(ing["id"]),
            "ingredient_name": ing["name"],
            "new_stock_qty": float(ing["stock_qty"]),
            "affected_menu_items": affected_names,
        }),
    )

    return RestockResponse(
        ingredient_id=str(ing["id"]),
        ingredient_name=ing["name"],
        new_stock_qty=float(ing["stock_qty"]),
        cleared_86_keys=cleared_keys,
        affected_menu_items=affected_names,
    )