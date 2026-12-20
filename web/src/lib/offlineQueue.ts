export interface QueuedOrder {
  idempotencyKey: string;
  payload: Record<string, unknown>;
  token: string;
  createdAt: string;
}

const QUEUE_KEY = "atelier_offline_order_queue";

export function loadOfflineQueue(): QueuedOrder[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedOrder[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineOrder(order: QueuedOrder): QueuedOrder[] {
  const next = [...loadOfflineQueue(), order];
  localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  return next;
}

export function clearOfflineQueue() {
  localStorage.removeItem(QUEUE_KEY);
}

export async function flushOfflineQueue(apiBase: string): Promise<{ flushed: number; remaining: number }> {
  const queue = loadOfflineQueue();
  if (queue.length === 0) return { flushed: 0, remaining: 0 };

  const failed: QueuedOrder[] = [];
  let flushed = 0;

  for (const item of queue) {
    try {
      const res = await fetch(`${apiBase}/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${item.token}`,
          "Idempotency-Key": item.idempotencyKey,
        },
        body: JSON.stringify(item.payload),
      });
      if (res.ok || res.status === 409) {
        flushed += 1;
      } else {
        failed.push(item);
      }
    } catch {
      failed.push(item);
    }
  }

  localStorage.setItem(QUEUE_KEY, JSON.stringify(failed));
  return { flushed, remaining: failed.length };
}