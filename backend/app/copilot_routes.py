import json
import math
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth import require_roles
from app.db import db_state

router = APIRouter(prefix="/copilot", tags=["copilot-forecasting"])


def _r2(val: float | Decimal) -> float:
    return float(Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


class CopilotQuestion(BaseModel):
    question: str = Field(min_length=2, max_length=300)


@router.get("/forecast")
async def get_prep_forecast(
    demand_multiplier: float = 1.2,
    safety_buffer_pct: float = 15.0,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "EXPO", "CHEF")),
):
    """Compute dish demand and raw-ingredient prep/purchase list from live Postgres orders & BOM."""
    restaurant_id = user["restaurant_id"]
    mult = max(0.1, min(demand_multiplier, 5.0))
    buf = 1.0 + max(0.0, min(safety_buffer_pct, 100.0)) / 100.0

    async with db_state.pg_pool.acquire() as conn:
        menu_rows = await conn.fetch(
            """
            SELECT id, name, station_code, price_inr
            FROM menu_items
            WHERE restaurant_id = $1::uuid
            """,
            restaurant_id,
        )
        menu_by_name = {r["name"]: r for r in menu_rows}

        ticket_rows = await conn.fetch(
            """
            SELECT st.items_json
            FROM orders o
            JOIN order_courses oc ON oc.order_id = o.id
            JOIN station_tickets st ON st.course_id = oc.id
            WHERE o.restaurant_id = $1::uuid
              AND o.status <> 'CANCELLED'
            """,
            restaurant_id,
        )

        bom_rows = await conn.fetch(
            """
            SELECT rb.menu_item_id, rb.ingredient_id, rb.qty_required,
                   i.name AS ing_name, i.unit, i.stock_qty, i.low_threshold
            FROM recipe_bom rb
            JOIN ingredients i ON i.id = rb.ingredient_id
            WHERE i.restaurant_id = $1::uuid
            """,
            restaurant_id,
        )

        ing_rows = await conn.fetch(
            """
            SELECT id, name, unit, stock_qty, low_threshold
            FROM ingredients
            WHERE restaurant_id = $1::uuid
            ORDER BY name ASC
            """,
            restaurant_id,
        )

    sold_counts: dict[str, int] = defaultdict(int)
    for row in ticket_rows:
        items = json.loads(row["items_json"]) if isinstance(row["items_json"], str) else row["items_json"]
        for it in items:
            sold_counts[it["name"]] += int(it["qty"])

    dish_forecasts = []
    projected_dish_units: dict[str, int] = {}
    total_projected_rev = 0.0

    for name, m in menu_by_name.items():
        observed = sold_counts.get(name, 0)
        # Apply baseline floor of 1 if no history yet
        base = observed if observed > 0 else 1
        forecast_qty = math.ceil(base * mult * buf)
        price = float(m["price_inr"])
        proj_rev = _r2(forecast_qty * price)
        total_projected_rev += proj_rev
        projected_dish_units[str(m["id"])] = forecast_qty
        dish_forecasts.append(
            {
                "menu_item_id": str(m["id"]),
                "name": name,
                "station_code": m["station_code"],
                "observed_qty": observed,
                "forecast_qty": forecast_qty,
                "projected_revenue_inr": proj_rev,
            }
        )

    dish_forecasts.sort(key=lambda d: d["forecast_qty"], reverse=True)

    ing_needed: dict[str, float] = defaultdict(float)
    for b in bom_rows:
        mid = str(b["menu_item_id"])
        iid = str(b["ingredient_id"])
        ing_needed[iid] += float(b["qty_required"]) * projected_dish_units.get(mid, 0)

    prep_list = []
    shortage_count = 0
    for ing in ing_rows:
        iid = str(ing["id"])
        required = _r2(ing_needed.get(iid, 0.0))
        stock = _r2(float(ing["stock_qty"]))
        low = float(ing["low_threshold"])
        shortage = _r2(max(0.0, required - stock))
        if shortage > 0:
            status_label = "SHORTAGE"
            shortage_count += 1
        elif stock <= low * 1.25:
            status_label = "TIGHT"
        else:
            status_label = "READY"
        prep_list.append(
            {
                "ingredient_id": iid,
                "name": ing["name"],
                "unit": ing["unit"],
                "current_stock": stock,
                "required_for_service": required,
                "purchase_qty": shortage,
                "status": status_label,
            }
        )

    return {
        "demand_multiplier": mult,
        "safety_buffer_pct": safety_buffer_pct,
        "total_projected_revenue_inr": _r2(total_projected_rev),
        "shortage_count": shortage_count,
        "dishes": dish_forecasts,
        "ingredients": prep_list,
    }


@router.post("/ask")
async def ask_owner_copilot(
    payload: CopilotQuestion,
    user: dict = Depends(require_roles("OWNER", "MANAGER")),
):
    """Deterministic, SQL-grounded owner copilot answering live ops questions without hallucinations."""
    restaurant_id = user["restaurant_id"]
    q = payload.question.lower().strip()

    async with db_state.pg_pool.acquire() as conn:
        if any(k in q for k in ("revenue", "sales", "gst", "bill", "paid", "cash", "upi")):
            row = await conn.fetchrow(
                """
                SELECT
                    COALESCE(SUM(total_inr), 0) AS billed,
                    COALESCE(SUM(cgst_inr + sgst_inr), 0) AS gst,
                    COUNT(*) AS check_count
                FROM checks
                WHERE restaurant_id = $1::uuid
                """,
                restaurant_id,
            )
            paid_row = await conn.fetchrow(
                """
                SELECT
                    COALESCE(SUM(amount_inr), 0) AS collected,
                    COALESCE(SUM(tip_inr), 0) AS tips,
                    COUNT(*) AS payment_count
                FROM payments
                WHERE restaurant_id = $1::uuid
                """,
                restaurant_id,
            )
            billed = _r2(row["billed"])
            gst = _r2(row["gst"])
            collected = _r2(paid_row["collected"])
            outstanding = _r2(max(0.0, billed - collected))
            return {
                "intent": "REVENUE_AND_GST",
                "answer": (
                    f"Across {row['check_count']} check(s), total billed is ₹{billed:,.2f} "
                    f"(including ₹{gst:,.2f} GST). You've collected ₹{collected:,.2f} across "
                    f"{paid_row['payment_count']} payment(s), leaving ₹{outstanding:,.2f} outstanding."
                ),
                "metrics": [
                    {"label": "Total Billed", "value": f"₹{billed:,.2f}"},
                    {"label": "Collected", "value": f"₹{collected:,.2f}"},
                    {"label": "GST (5%)", "value": f"₹{gst:,.2f}"},
                    {"label": "Outstanding", "value": f"₹{outstanding:,.2f}"},
                ],
                "sources": ["checks", "payments"],
            }

        if any(k in q for k in ("bottleneck", "slow", "kds", "station", "prep time")):
            rows = await conn.fetch(
                """
                SELECT
                    st.station_code,
                    COUNT(*) AS total_tickets,
                    AVG(EXTRACT(EPOCH FROM (st.ready_at - st.fired_at))) AS avg_s,
                    PERCENTILE_CONT(0.9) WITHIN GROUP (
                        ORDER BY EXTRACT(EPOCH FROM (st.ready_at - st.fired_at))
                    ) AS p90_s
                FROM station_tickets st
                JOIN order_courses oc ON oc.id = st.course_id
                JOIN orders o ON o.id = oc.order_id
                WHERE o.restaurant_id = $1::uuid
                  AND st.ready_at IS NOT NULL
                  AND st.fired_at IS NOT NULL
                GROUP BY st.station_code
                ORDER BY p90_s DESC
                """,
                restaurant_id,
            )
            if not rows:
                return {
                    "intent": "KDS_BOTTLENECK",
                    "answer": "No completed KDS tickets yet — bump a ticket Ready on GRILL or GARDE_MANGER to populate p90 timings.",
                    "metrics": [],
                    "sources": ["station_tickets"],
                }
            top = rows[0]
            return {
                "intent": "KDS_BOTTLENECK",
                "answer": (
                    f"{top['station_code']} is your current slowest station with a p90 prep time of "
                    f"{_r2(top['p90_s'])}s (avg {_r2(top['avg_s'])}s across {top['total_tickets']} ticket(s))."
                ),
                "metrics": [
                    {"label": "Bottleneck Station", "value": str(top["station_code"])},
                    {"label": "p90 Prep (s)", "value": f"{_r2(top['p90_s'])}s"},
                    {"label": "Avg Prep (s)", "value": f"{_r2(top['avg_s'])}s"},
                    {"label": "Completed Tickets", "value": str(top["total_tickets"])},
                ],
                "sources": ["station_tickets"],
            }

        if any(k in q for k in ("dpdp", "privacy", "audit", "erase", "compliance")):
            total_logs = await conn.fetchval(
                "SELECT COUNT(*) FROM audit_logs WHERE restaurant_id = $1::uuid",
                restaurant_id,
            )
            erased = await conn.fetchval(
                "SELECT COUNT(*) FROM audit_logs WHERE restaurant_id = $1::uuid AND action = 'DPDP_PII_ERASED'",
                restaurant_id,
            )
            consents = await conn.fetchval(
                "SELECT COUNT(*) FROM guest_privacy_consents WHERE restaurant_id = $1::uuid AND consent_given = TRUE",
                restaurant_id,
            )
            return {
                "intent": "DPDP_AND_AUDIT",
                "answer": (
                    f"You have {total_logs} immutable audit event(s), {consents} active DPDP guest "
                    f"consent(s), and {erased} completed Right-to-Erasure request(s)."
                ),
                "metrics": [
                    {"label": "Audit Events", "value": str(total_logs)},
                    {"label": "Active Consents", "value": str(consents)},
                    {"label": "PII Erasures", "value": str(erased)},
                ],
                "sources": ["audit_logs", "guest_privacy_consents"],
            }

        # Default: live low-stock & restock report
        low_rows = await conn.fetch(
            """
            SELECT name, stock_qty, low_threshold, unit
            FROM ingredients
            WHERE restaurant_id = $1::uuid
            ORDER BY (stock_qty - low_threshold) ASC
            """,
            restaurant_id,
        )
        at_risk = [r for r in low_rows if float(r["stock_qty"]) <= float(r["low_threshold"])]
        if at_risk:
            names = ", ".join(
                f"{r['name']} ({_r2(r['stock_qty'])} {r['unit']})" for r in at_risk
            )
            answer = f"{len(at_risk)} ingredient(s) are at or below threshold and risk triggering an 86: {names}."
        else:
            answer = "All tracked ingredients are safely above their low-stock thresholds."
        return {
            "intent": "INVENTORY_RISK",
            "answer": answer,
            "metrics": [
                {
                    "label": str(r["name"]),
                    "value": f"{_r2(r['stock_qty'])} {r['unit']}",
                }
                for r in low_rows
            ],
            "sources": ["ingredients"],
        }