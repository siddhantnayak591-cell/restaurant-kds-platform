import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.auth import require_roles
from app.db import db_state

router = APIRouter(prefix="/safety", tags=["safety-dpdp"])


class ConsentRequest(BaseModel):
    consent_given: bool
    allergen_flags: list[str] = Field(default_factory=list)


class AllergenCheckRequest(BaseModel):
    menu_item_ids: list[UUID]


@router.get("/menu")
async def get_safe_menu(
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "CHEF", "EXPO", "GUEST")),
):
    """Return menu items with live availability and structured allergen tags."""
    async with db_state.pg_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, name, station_code, is_available, price_inr, allergens
            FROM menu_items
            WHERE restaurant_id = $1::uuid
            ORDER BY name ASC
            """,
            user["restaurant_id"],
        )
    return {
        "items": [
            {
                "id": str(r["id"]),
                "name": r["name"],
                "station_code": r["station_code"],
                "is_available": r["is_available"],
                "price_inr": float(r["price_inr"]),
                "allergens": list(r["allergens"] or []),
            }
            for r in rows
        ]
    }


@router.get("/sessions/{session_id}/consent")
async def get_session_consent(
    session_id: UUID,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "GUEST")),
):
    """Read DPDP consent status and active allergen flags for a table session."""
    async with db_state.pg_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT consent_given, consent_purpose, allergen_flags, erased_at, updated_at
            FROM guest_privacy_consents
            WHERE restaurant_id = $1::uuid AND session_id = $2::uuid
            """,
            user["restaurant_id"],
            str(session_id),
        )
    if not row:
        return {
            "session_id": str(session_id),
            "consent_given": False,
            "consent_purpose": "ORDER_FULFILLMENT",
            "allergen_flags": [],
            "erased_at": None,
        }
    return {
        "session_id": str(session_id),
        "consent_given": row["consent_given"],
        "consent_purpose": row["consent_purpose"],
        "allergen_flags": list(row["allergen_flags"] or []),
        "erased_at": row["erased_at"].isoformat() if row["erased_at"] else None,
        "updated_at": row["updated_at"].isoformat(),
    }


@router.post("/sessions/{session_id}/consent")
async def upsert_session_consent(
    session_id: UUID,
    payload: ConsentRequest,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "GUEST")),
):
    """Record explicit DPDP Act 2023 consent and table-level allergen declarations."""
    normalized = sorted({a.strip().upper() for a in payload.allergen_flags if a.strip()})
    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            exists = await conn.fetchval(
                "SELECT 1 FROM table_sessions WHERE id = $1::uuid AND restaurant_id = $2::uuid",
                str(session_id),
                user["restaurant_id"],
            )
            if not exists:
                raise HTTPException(status_code=404, detail="Table session not found")

            row = await conn.fetchrow(
                """
                INSERT INTO guest_privacy_consents
                    (restaurant_id, session_id, consent_given, allergen_flags, erased_at, updated_at)
                VALUES ($1::uuid, $2::uuid, $3, $4::text[], NULL, NOW())
                ON CONFLICT (restaurant_id, session_id) DO UPDATE SET
                    consent_given = EXCLUDED.consent_given,
                    allergen_flags = EXCLUDED.allergen_flags,
                    erased_at = NULL,
                    updated_at = NOW()
                RETURNING consent_given, allergen_flags, updated_at
                """,
                user["restaurant_id"],
                str(session_id),
                payload.consent_given,
                normalized,
            )

            await conn.execute(
                """
                INSERT INTO audit_logs
                    (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
                VALUES ($1::uuid, $2, $3, 'DPDP_CONSENT_UPDATED', 'TABLE_SESSION', $4, $5::jsonb)
                """,
                user["restaurant_id"],
                str(user.get("sub", "unknown")),
                str(user.get("role", "UNKNOWN")),
                str(session_id),
                json.dumps({"consent_given": payload.consent_given, "allergen_flags": normalized}),
            )

    return {
        "session_id": str(session_id),
        "consent_given": row["consent_given"],
        "allergen_flags": list(row["allergen_flags"] or []),
        "updated_at": row["updated_at"].isoformat(),
    }


@router.post("/sessions/{session_id}/check-allergens")
async def check_allergen_conflicts(
    session_id: UUID,
    payload: AllergenCheckRequest,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "GUEST")),
):
    """Cross-check selected menu items against declared guest allergens."""
    menu_ids = [str(mid) for mid in payload.menu_item_ids]
    async with db_state.pg_pool.acquire() as conn:
        declared = await conn.fetchval(
            """
            SELECT allergen_flags FROM guest_privacy_consents
            WHERE restaurant_id = $1::uuid AND session_id = $2::uuid AND erased_at IS NULL
            """,
            user["restaurant_id"],
            str(session_id),
        )
        declared_set = {a.upper() for a in (declared or [])}
        if not declared_set or not menu_ids:
            return {"safe": True, "conflicts": []}

        items = await conn.fetch(
            """
            SELECT id, name, allergens
            FROM menu_items
            WHERE restaurant_id = $1::uuid AND id = ANY($2::uuid[])
            """,
            user["restaurant_id"],
            menu_ids,
        )

    conflicts = []
    for item in items:
        item_allergens = {a.upper() for a in (item["allergens"] or [])}
        overlap = sorted(declared_set & item_allergens)
        if overlap:
            conflicts.append(
                {
                    "menu_item_id": str(item["id"]),
                    "name": item["name"],
                    "matched_allergens": overlap,
                }
            )
    return {"safe": len(conflicts) == 0, "conflicts": conflicts}


@router.delete("/sessions/{session_id}/erase-pii", status_code=status.HTTP_200_OK)
async def erase_guest_pii(
    session_id: UUID,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "GUEST")),
):
    """DPDP Act 2023 Right to Erasure: wipe personal allergen/consent data & log immutably."""
    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            updated = await conn.fetchrow(
                """
                UPDATE guest_privacy_consents
                SET consent_given = FALSE,
                    allergen_flags = '{}'::text[],
                    erased_at = NOW(),
                    updated_at = NOW()
                WHERE restaurant_id = $1::uuid AND session_id = $2::uuid
                RETURNING erased_at
                """,
                user["restaurant_id"],
                str(session_id),
            )
            if not updated:
                raise HTTPException(status_code=404, detail="No privacy record found for this session")

            await conn.execute(
                """
                INSERT INTO audit_logs
                    (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
                VALUES ($1::uuid, $2, $3, 'DPDP_PII_ERASED', 'TABLE_SESSION', $4, $5::jsonb)
                """,
                user["restaurant_id"],
                str(user.get("sub", "unknown")),
                str(user.get("role", "UNKNOWN")),
                str(session_id),
                json.dumps({"erased_at": updated["erased_at"].isoformat()}),
            )

    return {
        "session_id": str(session_id),
        "status": "ERASED",
        "erased_at": updated["erased_at"].isoformat(),
    }