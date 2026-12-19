import asyncio
import random
import statistics
import time
import httpx

BASE_URL = "http://127.0.0.1:8000"
RESTAURANT_ID = "11111111-1111-1111-1111-111111111111"
SESSION_ID = "22222222-2222-2222-2222-222222222222"
WAGYU_ITEM_ID = "44444444-4444-4444-4444-444444444441"
SCALLOP_ITEM_ID = "44444444-4444-4444-4444-444444444442"

def percentile(data: list[float], p: float) -> float:
    if not data:
        return 0.0
    s = sorted(data)
    k = int(round((p / 100.0) * (len(s) - 1)))
    return s[k]

async def run_rush(num_requests: int = 50):
    latencies_ms: list[float] = []
    status_counts: dict[int, int] = {}

    async with httpx.AsyncClient(base_url=BASE_URL, timeout=10.0) as client:
        # 1. Verify server is up
        r = await client.get("/health")
        r.raise_for_status()

        async def send_order(i: int):
            item_id = random.choice([WAGYU_ITEM_ID, SCALLOP_ITEM_ID])
            payload = {
                "session_id": SESSION_ID,
                "restaurant_id": RESTAURANT_ID,
                "items": [{"menu_item_id": item_id, "qty": 1, "course_number": 1}],
            }
            t0 = time.perf_counter()
            resp = await client.post(
                "/orders",
                json=payload,
                headers={"Idempotency-Key": f"bench-{time.time_ns()}-{i}"},
            )
            latencies_ms.append((time.perf_counter() - t0) * 1000)
            status_counts[resp.status_code] = status_counts.get(resp.status_code, 0) + 1

        start = time.perf_counter()
        await asyncio.gather(*(send_order(i) for i in range(num_requests)))
        total_s = time.perf_counter() - start

        # 2. Fetch station bottleneck analytics
        analytics = (
            await client.get(
                "/analytics/stations",
                params={"restaurant_id": RESTAURANT_ID, "lookback_days": 7},
            )
        ).json()

    print("\n=== Dinner-Rush Benchmark Summary ===")
    print(f"Total requests : {num_requests} in {total_s:.3f}s ({num_requests / total_s:.1f} req/s)")
    print(f"Status counts  : {status_counts}")
    print(f"Mean latency   : {statistics.mean(latencies_ms):.2f} ms")
    print(f"p50 latency    : {percentile(latencies_ms, 50):.2f} ms")
    print(f"p90 latency    : {percentile(latencies_ms, 90):.2f} ms")
    print(f"p99 latency    : {percentile(latencies_ms, 99):.2f} ms")
    print("\n=== Station Analytics Snapshot ===")
    print(analytics)

if __name__ == "__main__":
    asyncio.run(run_rush(50))