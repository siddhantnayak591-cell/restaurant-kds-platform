import json
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.auth import require_roles
from app.db import db_state

router = APIRouter(prefix="/billing", tags=["billing"])

# Standard Indian standalone restaurant GST: 5% split equally as 2.5% CGST + 2.5% SGST
CGST_RATE = Decimal("0.025")
SGST_RATE = Decimal("0.025")
SAC_CODE = "996331"  # Restaurant & mobile food service activities


def _money(val: Decimal | float | int | str) -> Decimal:
    return Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


async def _write_audit(
    conn,
    restaurant_id: str,
    user: dict,
    action: str,
    entity_type: str,
    entity_id: str,
    details: dict,
):
    await conn.execute(
        """
        INSERT INTO audit_logs
            (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
        VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb)
        """,
        restaurant_id,
        str(user.get("sub", "unknown")),
        str(user.get("role", "UNKNOWN")),
        action,
        entity_type,
        entity_id,
        json.dumps(details),
    )


class RecordPaymentRequest(BaseModel):
    method: Literal["UPI", "CARD", "CASH", "RAZORPAY_MOCK"]
    amount_inr: Decimal = Field(gt=0)
    tip_inr: Decimal = Field(default=Decimal("0.00"), ge=0)
    reference_code: str | None = None


@router.get("/sessions/{session_id}/check")
async def get_or_sync_check(
    session_id: UUID,
    service_charge_pct: float = 0.0,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "GUEST")),
):
    """Compute live itemized GST bill for a table session and sync its check row."""
    restaurant_id = user["restaurant_id"]
    if user.get("role") == "GUEST" and str(user.get("session_id")) != str(session_id):
        raise HTTPException(status_code=403, detail="Guests may only view their own table check")

    if not (0.0 <= service_charge_pct <= 15.0):
        raise HTTPException(status_code=400, detail="service_charge_pct must be between 0 and 15")

    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            session_exists = await conn.fetchval(
                "SELECT 1 FROM table_sessions WHERE id = $1::uuid AND restaurant_id = $2::uuid",
                str(session_id),
                restaurant_id,
            )
            if not session_exists:
                raise HTTPException(status_code=404, detail="Table session not found")

            # Load menu prices for this restaurant
            menu_rows = await conn.fetch(
                "SELECT name, price_inr FROM menu_items WHERE restaurant_id = $1::uuid",
                restaurant_id,
            )
            price_map = {r["name"]: _money(r["price_inr"]) for r in menu_rows}

            # Aggregate items from station_tickets.items_json
            ticket_rows = await conn.fetch(
                """
                SELECT st.items_json, oc.course_number
                FROM orders o
                JOIN order_courses oc ON oc.order_id = o.id
                JOIN station_tickets st ON st.course_id = oc.id
                WHERE o.session_id = $1::uuid
                  AND o.restaurant_id = $2::uuid
                  AND o.status <> 'CANCELLED'
                ORDER BY oc.course_number ASC, o.created_at ASC
                """,
                str(session_id),
                restaurant_id,
            )

            grouped: dict[tuple[str, int], dict] = {}
            subtotal = Decimal("0.00")
            for row in ticket_rows:
                items = row["items_json"]
                if isinstance(items, str):
                    items = json.loads(items)
                course_num = int(row["course_number"])
                for item in items:
                    name = item["name"]
                    qty = int(item["qty"])
                    unit_price = price_map.get(name, Decimal("0.00"))
                    line_total = _money(unit_price * qty)
                    subtotal += line_total
                    key = (name, course_num)
                    if key not in grouped:
                        grouped[key] = {
                            "name": name,
                            "course_number": course_num,
                            "qty": 0,
                            "unit_price_inr": float(unit_price),
                            "line_total_inr": Decimal("0.00"),
                        }
                    grouped[key]["qty"] += qty
                    grouped[key]["line_total_inr"] += line_total

            line_items = [
                {
                    **entry,
                    "line_total_inr": float(_money(entry["line_total_inr"])),
                }
                for entry in grouped.values()
            ]

            subtotal = _money(subtotal)
            sc_rate = Decimal(str(service_charge_pct)) / Decimal("100")
            service_charge = _money(subtotal * sc_rate)
            taxable_value = subtotal + service_charge
            cgst = _money(taxable_value * CGST_RATE)
            sgst = _money(taxable_value * SGST_RATE)
            total = _money(taxable_value + cgst + sgst)

            # Upsert OPEN check (do not overwrite PAID check amounts)
            check_row = await conn.fetchrow(
                """
                INSERT INTO checks (
                    restaurant_id, session_id, status,
                    subtotal_inr, service_charge_inr, cgst_inr, sgst_inr, total_inr
                )
                VALUES ($1::uuid, $2::uuid, 'OPEN', $3, $4, $5, $6, $7)
                ON CONFLICT (restaurant_id, session_id) DO UPDATE SET
                    subtotal_inr = CASE WHEN checks.status = 'PAID' THEN checks.subtotal_inr ELSE EXCLUDED.subtotal_inr END,
                    service_charge_inr = CASE WHEN checks.status = 'PAID' THEN checks.service_charge_inr ELSE EXCLUDED.service_charge_inr END,
                    cgst_inr = CASE WHEN checks.status = 'PAID' THEN checks.cgst_inr ELSE EXCLUDED.cgst_inr END,
                    sgst_inr = CASE WHEN checks.status = 'PAID' THEN checks.sgst_inr ELSE EXCLUDED.sgst_inr END,
                    total_inr = CASE WHEN checks.status = 'PAID' THEN checks.total_inr ELSE EXCLUDED.total_inr END
                RETURNING *
                """,
                restaurant_id,
                str(session_id),
                subtotal,
                service_charge,
                cgst,
                sgst,
                total,
            )

            payment_rows = await conn.fetch(
                """
                SELECT id, method, amount_inr, tip_inr, reference_code, recorded_by, created_at
                FROM payments
                WHERE check_id = $1::uuid
                ORDER BY created_at ASC
                """,
                check_row["id"],
            )

            paid = sum((_money(p["amount_inr"]) for p in payment_rows), Decimal("0.00"))
            tips = sum((_money(p["tip_inr"]) for p in payment_rows), Decimal("0.00"))
            balance = max(Decimal("0.00"), _money(check_row["total_inr"]) - paid)

            return {
                "check_id": str(check_row["id"]),
                "session_id": str(session_id),
                "status": check_row["status"],
                "invoice_number": check_row["invoice_number"],
                "sac_code": SAC_CODE,
                "items": line_items,
                "subtotal_inr": float(check_row["subtotal_inr"]),
                "service_charge_inr": float(check_row["service_charge_inr"]),
                "cgst_2_5_inr": float(check_row["cgst_inr"]),
                "sgst_2_5_inr": float(check_row["sgst_inr"]),
                "total_inr": float(check_row["total_inr"]),
                "paid_inr": float(paid),
                "tips_inr": float(tips),
                "balance_due_inr": float(balance),
                "equal_splits": {
                    "2": float(_money(balance / Decimal("2"))),
                    "3": float(_money(balance / Decimal("3"))),
                    "4": float(_money(balance / Decimal("4"))),
                },
                "payments": [
                    {
                        "id": str(p["id"]),
                        "method": p["method"],
                        "amount_inr": float(p["amount_inr"]),
                        "tip_inr": float(p["tip_inr"]),
                        "reference_code": p["reference_code"],
                        "recorded_by": p["recorded_by"],
                        "created_at": p["created_at"].isoformat(),
                    }
                    for p in payment_rows
                ],
            }


@router.post("/checks/{check_id}/payments", status_code=status.HTTP_201_CREATED)
async def record_split_payment(
    check_id: UUID,
    payload: RecordPaymentRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER")),
):
    """Record a full or split payment idempotently and issue GST invoice on settlement."""
    restaurant_id = user["restaurant_id"]
    pay_amount = _money(payload.amount_inr)
    tip_amount = _money(payload.tip_inr)

    async with db_state.pg_pool.acquire() as conn:
        async with conn.transaction():
            # Idempotency guard (prevents double-tap duplicate charges)
            if idempotency_key:
                existing = await conn.fetchrow(
                    "SELECT id, check_id, method, amount_inr, tip_inr FROM payments WHERE idempotency_key = $1",
                    idempotency_key,
                )
                if existing:
                    return {
                        "payment_id": str(existing["id"]),
                        "check_id": str(existing["check_id"]),
                        "method": existing["method"],
                        "amount_inr": float(existing["amount_inr"]),
                        "tip_inr": float(existing["tip_inr"]),
                        "idempotent_replay": True,
                    }

            check_row = await conn.fetchrow(
                """
                SELECT * FROM checks
                WHERE id = $1::uuid AND restaurant_id = $2::uuid
                FOR UPDATE
                """,
                str(check_id),
                restaurant_id,
            )
            if not check_row:
                raise HTTPException(status_code=404, detail="Check not found")
            if check_row["status"] == "PAID":
                raise HTTPException(status_code=409, detail="Check is already fully paid")

            already_paid = await conn.fetchval(
                "SELECT COALESCE(SUM(amount_inr), 0) FROM payments WHERE check_id = $1::uuid",
                check_row["id"],
            )
            already_paid = _money(already_paid)
            check_total = _money(check_row["total_inr"])
            remaining_before = max(Decimal("0.00"), check_total - already_paid)

            if check_total <= Decimal("0.00"):
                raise HTTPException(status_code=400, detail="Cannot record payment on a zero-total check")
            if pay_amount > remaining_before:
                raise HTTPException(
                    status_code=409,
                    detail=f"Payment ₹{pay_amount} exceeds remaining balance ₹{remaining_before}",
                )

            ref_code = payload.reference_code or f"PAY-{int(datetime.now(timezone.utc).timestamp())}"
            payment_id = await conn.fetchval(
                """
                INSERT INTO payments
                    (check_id, restaurant_id, method, amount_inr, tip_inr, reference_code, idempotency_key, recorded_by)
                VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)
                RETURNING id
                """,
                check_row["id"],
                restaurant_id,
                payload.method,
                pay_amount,
                tip_amount,
                ref_code,
                idempotency_key,
                str(user.get("sub", "staff")),
            )

            new_paid = already_paid + pay_amount
            new_balance = max(Decimal("0.00"), check_total - new_paid)
            new_status = "PAID" if new_balance == Decimal("0.00") else "PARTIALLY_PAID"
            invoice_number = check_row["invoice_number"]

            if new_status == "PAID" and not invoice_number:
                seq_num = await conn.fetchval("SELECT nextval('gst_invoice_seq')")
                year = datetime.now(timezone.utc).year
                invoice_number = f"INV-{year}-{int(seq_num):04d}"

            await conn.execute(
                """
                UPDATE checks
                SET status = $1::varchar,
                    invoice_number = $2,
                    closed_at = CASE WHEN $1::varchar = 'PAID' THEN NOW() ELSE closed_at END
                WHERE id = $3::uuid
                """,
                new_status,
                invoice_number,
                check_row["id"],
            )

            await _write_audit(
                conn,
                restaurant_id,
                user,
                action="CHECK_SETTLED" if new_status == "PAID" else "PAYMENT_RECORDED",
                entity_type="CHECK",
                entity_id=str(check_row["id"]),
                details={
                    "payment_id": str(payment_id),
                    "method": payload.method,
                    "amount_inr": float(pay_amount),
                    "tip_inr": float(tip_amount),
                    "remaining_balance_inr": float(new_balance),
                    "invoice_number": invoice_number,
                },
            )

            return {
                "payment_id": str(payment_id),
                "check_id": str(check_row["id"]),
                "check_status": new_status,
                "invoice_number": invoice_number,
                "paid_inr": float(new_paid),
                "balance_due_inr": float(new_balance),
                "reference_code": ref_code,
            }


@router.get("/checks/{check_id}/invoice")
async def get_gst_invoice(
    check_id: UUID,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER", "GUEST")),
):
    """Return a structured GST tax invoice payload for a check."""
    restaurant_id = user["restaurant_id"]
    async with db_state.pg_pool.acquire() as conn:
        check_row = await conn.fetchrow(
            "SELECT * FROM checks WHERE id = $1::uuid AND restaurant_id = $2::uuid",
            str(check_id),
            restaurant_id,
        )
        if not check_row:
            raise HTTPException(status_code=404, detail="Check not found")

        payments = await conn.fetch(
            "SELECT method, amount_inr, tip_inr, reference_code, created_at FROM payments WHERE check_id = $1::uuid ORDER BY created_at ASC",
            check_row["id"],
        )

        return {
            "restaurant_name": "L'Atelier Obsidian",
            "sac_code": SAC_CODE,
            "gstin_placeholder": "21AAAAA0000A1Z5 (Demo)",
            "invoice_number": check_row["invoice_number"] or "DRAFT-UNPAID",
            "status": check_row["status"],
            "issued_at": (check_row["closed_at"] or check_row["created_at"]).isoformat(),
            "subtotal_inr": float(check_row["subtotal_inr"]),
            "service_charge_inr": float(check_row["service_charge_inr"]),
            "cgst_2_5_inr": float(check_row["cgst_inr"]),
            "sgst_2_5_inr": float(check_row["sgst_inr"]),
            "total_inr": float(check_row["total_inr"]),
            "payments": [
                {
                    "method": p["method"],
                    "amount_inr": float(p["amount_inr"]),
                    "tip_inr": float(p["tip_inr"]),
                    "reference_code": p["reference_code"],
                    "created_at": p["created_at"].isoformat(),
                }
                for p in payments
            ],
        }


@router.get("/audit-logs")
async def list_audit_logs(
    limit: int = 25,
    user: dict = Depends(require_roles("OWNER", "MANAGER")),
):
    """Manager/Owner-only immutable financial audit log feed."""
    safe_limit = max(1, min(limit, 100))
    async with db_state.pg_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, actor_id, actor_role, action, entity_type, entity_id, details, created_at
            FROM audit_logs
            WHERE restaurant_id = $1::uuid
            ORDER BY created_at DESC
            LIMIT $2
            """,
            user["restaurant_id"],
            safe_limit,
        )
        return {
            "logs": [
                {
                    "id": str(r["id"]),
                    "actor_id": r["actor_id"],
                    "actor_role": r["actor_role"],
                    "action": r["action"],
                    "entity_type": r["entity_type"],
                    "entity_id": r["entity_id"],
                    "details": json.loads(r["details"]) if isinstance(r["details"], str) else r["details"],
                    "created_at": r["created_at"].isoformat(),
                }
                for r in rows
            ]
        }