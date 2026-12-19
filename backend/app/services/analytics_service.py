from uuid import UUID
from app.db import db_state

async def get_station_bottlenecks(restaurant_id: UUID, lookback_days: int = 7) -> dict:
    async with db_state.pg_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT
                st.station_code,
                COUNT(*)::int AS total_tickets,
                ROUND(
                    AVG(EXTRACT(EPOCH FROM (st.completed_at - st.started_at)))::numeric,
                    3
                )::float AS avg_prep_secs,
                ROUND(
                    PERCENTILE_CONT(0.90) WITHIN GROUP (
                        ORDER BY EXTRACT(EPOCH FROM (st.completed_at - st.started_at))
                    )::numeric,
                    3
                )::float AS p90_prep_secs
            FROM station_tickets st
            JOIN order_courses oc ON st.course_id = oc.id
            JOIN orders o ON oc.order_id = o.id
            WHERE o.restaurant_id = $1::uuid
              AND st.started_at IS NOT NULL
              AND st.completed_at IS NOT NULL
              AND st.started_at >= NOW() - ($2::int * INTERVAL '1 day')
            GROUP BY st.station_code
            ORDER BY p90_prep_secs DESC
            """,
            str(restaurant_id),
            lookback_days,
        )

    stations = [dict(r) for r in rows]
    bottleneck = stations[0]["station_code"] if stations else None
    return {
        "restaurant_id": str(restaurant_id),
        "lookback_days": lookback_days,
        "bottleneck_station": bottleneck,
        "stations": stations,
    }