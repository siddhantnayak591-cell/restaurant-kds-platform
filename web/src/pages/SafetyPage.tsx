import { useEffect, useState } from "react";
import {
  DEMO_SESSION_ID,
  RESTAURANT_ID,
  SCALLOP_ID,
  WAGYU_ID,
  type AuthSession,
  apiFetch,
} from "../lib/api";
import {
  type QueuedOrder,
  enqueueOfflineOrder,
  flushOfflineQueue,
  loadOfflineQueue,
} from "../lib/offlineQueue";
import {
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
  RefreshCw,
} from "lucide-react";

const ALLERGEN_OPTIONS = ["SHELLFISH", "SOY", "DAIRY", "NUTS", "GLUTEN"];

interface MenuItemRow {
  id: string;
  name: string;
  station_code: string;
  is_available: boolean;
  price_inr: number;
  allergens: string[];
}

interface ConflictRow {
  menu_item_id: string;
  name: string;
  matched_allergens: string[];
}

export function SafetyPage({ session }: { session: AuthSession }) {
  const [sessionId, setSessionId] = useState(DEMO_SESSION_ID);
  const [menu, setMenu] = useState<MenuItemRow[]>([]);
  const [consentGiven, setConsentGiven] = useState(true);
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>([]);
  const [erasedAt, setErasedAt] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [checkedSafe, setCheckedSafe] = useState<boolean | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [queue, setQueue] = useState<QueuedOrder[]>(() => loadOfflineQueue());
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);

  useEffect(() => {
    const onUp = () => setIsOnline(true);
    const onDown = () => setIsOnline(false);
    window.addEventListener("online", onUp);
    window.addEventListener("offline", onDown);
    return () => {
      window.removeEventListener("online", onUp);
      window.removeEventListener("offline", onDown);
    };
  }, []);

  async function loadAll() {
    const [menuRes, consentRes] = await Promise.all([
      apiFetch<{ items?: MenuItemRow[] }>("/safety/menu", {}, session.access_token),
      apiFetch<{
        consent_given?: boolean;
        allergen_flags?: string[];
        erased_at?: string | null;
      }>(`/safety/sessions/${sessionId}/consent`, {}, session.access_token),
    ]);
    if (menuRes.ok && menuRes.data.items) setMenu(menuRes.data.items);
    if (consentRes.ok) {
      setConsentGiven(Boolean(consentRes.data.consent_given));
      setSelectedAllergens(consentRes.data.allergen_flags ?? []);
      setErasedAt(consentRes.data.erased_at ?? null);
    }
    setQueue(loadOfflineQueue());
  }

  useEffect(() => {
    loadAll();
  }, [session.access_token, sessionId]);

  function toggleAllergen(tag: string) {
    setSelectedAllergens((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }

  async function saveConsentAndCheck() {
    setMsg(null);
    const res = await apiFetch<{
      consent_given?: boolean;
      allergen_flags?: string[];
      detail?: string;
    }>(
      `/safety/sessions/${sessionId}/consent`,
      {
        method: "POST",
        body: JSON.stringify({
          consent_given: consentGiven,
          allergen_flags: selectedAllergens,
        }),
      },
      session.access_token
    );
    if (!res.ok) {
      setMsg({ ok: false, text: `${res.status}: ${res.data.detail || "Could not save consent"}` });
      return;
    }
    setErasedAt(null);
    const checkRes = await apiFetch<{ safe?: boolean; conflicts?: ConflictRow[] }>(
      `/safety/sessions/${sessionId}/check-allergens`,
      {
        method: "POST",
        body: JSON.stringify({ menu_item_ids: [SCALLOP_ID, WAGYU_ID] }),
      },
      session.access_token
    );
    if (checkRes.ok) {
      setCheckedSafe(Boolean(checkRes.data.safe));
      setConflicts(checkRes.data.conflicts ?? []);
    }
    setMsg({ ok: true, text: "Saved DPDP consent & ran live allergen conflict check." });
  }

  async function erasePii() {
    const res = await apiFetch<{ status?: string; erased_at?: string; detail?: string }>(
      `/safety/sessions/${sessionId}/erase-pii`,
      { method: "DELETE" },
      session.access_token
    );
    if (res.ok) {
      setConsentGiven(false);
      setSelectedAllergens([]);
      setConflicts([]);
      setCheckedSafe(null);
      setErasedAt(res.data.erased_at ?? new Date().toISOString());
      setMsg({ ok: true, text: "DPDP Right to Erasure complete. Logged immutably as DPDP_PII_ERASED." });
    } else {
      setMsg({ ok: false, text: `${res.status}: ${res.data.detail || "Erasure failed"}` });
    }
  }

  function queueDemoOfflineOrder() {
    const next = enqueueOfflineOrder({
      idempotencyKey: `offline-${Date.now()}`,
      payload: {
        session_id: sessionId,
        restaurant_id: RESTAURANT_ID,
        items: [{ menu_item_id: SCALLOP_ID, qty: 1, course_number: 1 }],
      },
      token: session.access_token,
      createdAt: new Date().toISOString(),
    });
    setQueue(next);
    setMsg({ ok: true, text: "Queued 1 demo order locally in Offline LAN Queue (with Idempotency-Key)." });
  }

  async function flushQueue() {
    const result = await flushOfflineQueue("http://127.0.0.1:8000");
    setQueue(loadOfflineQueue());
    setMsg({
      ok: result.remaining === 0,
      text: `Replayed ${result.flushed} order(s). ${result.remaining} remaining in queue.`,
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Allergen Safety, DPDP Privacy &amp; Offline LAN Queue</h1>
          <p className="text-xs text-slate-400">
            India DPDP Act 2023 consent/erasure · Automatic allergen conflict detection · Idempotent offline replay
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <input
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value.trim())}
            className="w-64 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
          />
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 font-semibold hover:bg-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm ${
            msg.ok
              ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
              : "border-red-500/40 bg-red-950/30 text-red-200"
          }`}
        >
          {msg.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <AlertTriangle className="h-4 w-4 text-red-400" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* DPDP Consent & Allergen Conflict Checker */}
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex items-center gap-2 font-semibold text-amber-400">
            <ShieldCheck className="h-4 w-4" /> DPDP Act 2023 Consent &amp; Allergen Flags
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={consentGiven}
              onChange={(e) => setConsentGiven(e.target.checked)}
              className="h-4 w-4 accent-amber-500"
            />
            Guest explicitly consents to storing dietary/allergen flags strictly for order fulfillment.
          </label>

          <div>
            <div className="mb-2 text-xs font-semibold text-slate-300">Declared Table Allergens</div>
            <div className="flex flex-wrap gap-2">
              {ALLERGEN_OPTIONS.map((tag) => {
                const active = selectedAllergens.includes(tag);
                return (
                  <button
                    key={tag}
                    onClick={() => toggleAllergen(tag)}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                      active
                        ? "bg-red-600 text-white"
                        : "border border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={saveConsentAndCheck}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-500"
            >
              <ShieldCheck className="h-4 w-4" /> Save &amp; Check Menu Conflicts
            </button>
            <button
              onClick={erasePii}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-600"
            >
              <Trash2 className="h-4 w-4" /> Erase PII
            </button>
          </div>

          {erasedAt && (
            <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-400">
              Last erased under DPDP Right to Erasure:{" "}
              <span className="font-mono text-slate-200">{new Date(erasedAt).toLocaleString()}</span>
            </div>
          )}

          {checkedSafe !== null && (
            <div
              className={`rounded-lg border p-3 text-xs ${
                checkedSafe
                  ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                  : "border-red-500/40 bg-red-950/30 text-red-200"
              }`}
            >
              {checkedSafe ? (
                <div className="font-semibold">All menu items are safe for the declared allergens.</div>
              ) : (
                <div className="space-y-1.5">
                  <div className="font-bold">Allergen Conflict(s) Detected:</div>
                  {conflicts.map((c) => (
                    <div key={c.menu_item_id}>
                      • <span className="font-semibold">{c.name}</span> contains{" "}
                      <span className="font-mono font-bold">{c.matched_allergens.join(", ")}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Offline LAN Fallback Queue */}
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-sky-400">
              {isOnline ? <Wifi className="h-4 w-4 text-emerald-400" /> : <WifiOff className="h-4 w-4 text-red-400" />}
              Offline LAN Order Queue
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                isOnline ? "bg-emerald-900/60 text-emerald-300" : "bg-red-900/60 text-red-300"
              }`}
            >
              {isOnline ? "ONLINE" : "OFFLINE"}
            </span>
          </div>

          <p className="text-xs text-slate-400">
            Orders placed during a Wi-Fi outage are persisted locally with their{" "}
            <span className="font-mono text-slate-200">Idempotency-Key</span> and replayed safely on
            reconnect without creating duplicate kitchen tickets.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={queueDemoOfflineOrder}
              className="flex-1 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-500"
            >
              Queue Demo Offline Order
            </button>
            <button
              onClick={flushQueue}
              disabled={queue.length === 0}
              className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              Flush Queue ({queue.length})
            </button>
          </div>

          <div className="space-y-2">
            {queue.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-700 bg-slate-950 p-4 text-center text-xs text-slate-500">
                Offline queue is empty — all orders synced.
              </div>
            ) : (
              queue.map((q) => (
                <div
                  key={q.idempotencyKey}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
                >
                  <span className="font-mono text-amber-300">{q.idempotencyKey}</span>
                  <span className="text-slate-500">
                    {new Date(q.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>

          {menu.length > 0 && (
            <div className="border-t border-slate-800 pt-3">
              <div className="mb-2 text-xs font-semibold uppercase text-slate-400">
                Live Menu Allergen Matrix
              </div>
              <div className="space-y-1.5 text-xs">
                {menu.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between rounded bg-slate-950 px-3 py-1.5"
                  >
                    <span className="font-medium text-slate-200">{m.name}</span>
                    <span className="font-mono text-[11px] text-amber-300">
                      {m.allergens.length ? m.allergens.join(", ") : "None"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}