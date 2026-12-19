import { useState } from "react";
import {
  DEMO_SESSION_ID,
  SCALLOP_ID,
  WAGYU_ID,
  type AuthSession,
  apiFetch,
} from "../lib/api";
import {
  Check,
  Copy,
  ExternalLink,
  Flame,
  QrCode,
  Send,
  UtensilsCrossed,
} from "lucide-react";

interface OrderResponse {
  order_id?: string;
  courses_created?: number;
  tickets_created?: number;
  course_ids?: Record<string, string>;
  detail?: string;
}

interface QrResponse {
  session_id: string;
  table_pin: string;
  qr_token: string;
  qr_path: string;
  detail?: string;
}

export function ServerPage({ session }: { session: AuthSession }) {
  const [sessionId, setSessionId] = useState(DEMO_SESSION_ID);
  const [scallopQty, setScallopQty] = useState(1);
  const [wagyuQty, setWagyuQty] = useState(1);
  const [heldCourse2Id, setHeldCourse2Id] = useState<string | null>(null);
  const [orderMsg, setOrderMsg] = useState("");
  const [orderOk, setOrderOk] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [qrData, setQrData] = useState<QrResponse | null>(null);
  const [qrMsg, setQrMsg] = useState("");
  const [copied, setCopied] = useState(false);

  async function placeTwoCourseOrder() {
    const items: { menu_item_id: string; qty: number; course_number: number }[] = [];
    if (scallopQty > 0) {
      items.push({ menu_item_id: SCALLOP_ID, qty: scallopQty, course_number: 1 });
    }
    if (wagyuQty > 0) {
      items.push({ menu_item_id: WAGYU_ID, qty: wagyuQty, course_number: 2 });
    }
    if (items.length === 0) {
      setOrderOk(false);
      setOrderMsg("Select at least 1 item to place an order.");
      return;
    }

    setSubmitting(true);
    setOrderMsg("");
    const res = await apiFetch<OrderResponse>(
      "/orders",
      {
        method: "POST",
        headers: { "Idempotency-Key": `srv-${Date.now()}` },
        body: JSON.stringify({
          session_id: sessionId,
          restaurant_id: session.restaurant_id,
          items,
        }),
      },
      session.access_token
    );
    setSubmitting(false);

    if (res.ok) {
      const c2 = res.data.course_ids?.["2"] ?? null;
      setHeldCourse2Id(c2);
      setOrderOk(true);
      setOrderMsg(
        `Order placed (${res.data.courses_created ?? 0} course(s), ${res.data.tickets_created ?? 0} ticket(s) dispatched immediately).`
      );
    } else {
      setOrderOk(false);
      setOrderMsg(`${res.status}: ${res.data.detail || "Order failed (possibly 86'd)"}`);
    }
  }

  async function fireHeldCourse2() {
    if (!heldCourse2Id) return;
    const res = await apiFetch<{ tickets_dispatched?: number; detail?: string }>(
      `/courses/${heldCourse2Id}/fire`,
      {
        method: "POST",
        body: JSON.stringify({ restaurant_id: session.restaurant_id }),
      },
      session.access_token
    );
    if (res.ok) {
      setOrderOk(true);
      setOrderMsg(
        `Course 2 fired to GRILL (${res.data.tickets_dispatched ?? 1} ticket dispatched).`
      );
      setHeldCourse2Id(null);
    } else {
      setOrderOk(false);
      setOrderMsg(`${res.status}: ${res.data.detail || "Failed to fire Course 2"}`);
    }
  }

  async function issueQr() {
    setQrMsg("");
    const res = await apiFetch<QrResponse>(
      `/auth/sessions/${sessionId}/qr`,
      { method: "POST" },
      session.access_token
    );
    if (res.ok) {
      setQrData(res.data);
      setQrMsg("Rotated 6-digit table PIN and generated new HMAC-SHA256 QR link.");
    } else {
      setQrMsg(`${res.status}: ${res.data.detail || "Could not issue QR token"}`);
    }
  }

  const guestUrl = qrData ? `${window.location.origin}${qrData.qr_path}` : "";

  async function copyLink() {
    if (!guestUrl) return;
    await navigator.clipboard.writeText(guestUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Server Console — Course Hold/Fire &amp; Table QR</h1>
          <p className="text-xs text-slate-400">
            Table session <span className="font-mono text-slate-200">{sessionId.slice(0, 8)}</span>
            {" "}· Signed in as <span className="font-semibold text-amber-300">{session.role}</span>
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <label className="text-slate-400" htmlFor="session-id">Session ID</label>
          <input
            id="session-id"
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value.trim())}
            className="w-72 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
          />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 2-Course Order & Hold/Fire */}
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex items-center gap-2 font-semibold text-amber-400">
            <UtensilsCrossed className="h-4 w-4" /> Place Atomic 2-Course Order
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 p-3">
              <div>
                <div className="text-sm font-semibold text-slate-100">Seared Scallop Crudo</div>
                <div className="text-xs text-slate-400">Course 1 · GARDE_MANGER (fires immediately)</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setScallopQty((q) => Math.max(0, q - 1))}
                  className="h-7 w-7 rounded bg-slate-800 text-sm font-bold hover:bg-slate-700"
                >
                  -
                </button>
                <span className="w-6 text-center text-sm font-bold tabular-nums">{scallopQty}</span>
                <button
                  onClick={() => setScallopQty((q) => q + 1)}
                  className="h-7 w-7 rounded bg-slate-800 text-sm font-bold hover:bg-slate-700"
                >
                  +
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 p-3">
              <div>
                <div className="text-sm font-semibold text-slate-100">Truffle A5 Wagyu</div>
                <div className="text-xs text-slate-400">Course 2 · GRILL (held until fired)</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setWagyuQty((q) => Math.max(0, q - 1))}
                  className="h-7 w-7 rounded bg-slate-800 text-sm font-bold hover:bg-slate-700"
                >
                  -
                </button>
                <span className="w-6 text-center text-sm font-bold tabular-nums">{wagyuQty}</span>
                <button
                  onClick={() => setWagyuQty((q) => q + 1)}
                  className="h-7 w-7 rounded bg-slate-800 text-sm font-bold hover:bg-slate-700"
                >
                  +
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={placeTwoCourseOrder}
              disabled={submitting}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              {submitting ? "Sending..." : "Place Order"}
            </button>
            <button
              onClick={fireHeldCourse2}
              disabled={!heldCourse2Id}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
            >
              <Flame className="h-4 w-4" />
              {heldCourse2Id ? `Fire Course 2 (${heldCourse2Id.slice(0, 6)})` : "Fire Course 2"}
            </button>
          </div>

          {orderMsg && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                orderOk
                  ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                  : "border-red-500/40 bg-red-950/30 text-red-200"
              }`}
            >
              {orderMsg}
            </div>
          )}
        </section>

        {/* Ephemeral HMAC QR Token Issuer */}
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex items-center gap-2 font-semibold text-sky-400">
            <QrCode className="h-4 w-4" /> Ephemeral Table QR Issuer (HMAC-SHA256)
          </div>
          <p className="text-xs text-slate-400">
            Rotating the table QR invalidates any previous guest link immediately and issues a fresh
            6-digit PIN backed by Postgres.
          </p>

          <button
            onClick={issueQr}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            <QrCode className="h-4 w-4" /> Issue / Rotate Table QR
          </button>

          {qrMsg && (
            <div className="rounded-lg border border-sky-500/40 bg-sky-950/30 px-3 py-2 text-xs text-sky-200">
              {qrMsg}
            </div>
          )}

          {qrData && (
            <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-950 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs uppercase text-slate-400">Active Table PIN</span>
                <span className="rounded-md bg-amber-500/20 px-2.5 py-1 font-mono text-lg font-bold tracking-widest text-amber-300">
                  {qrData.table_pin}
                </span>
              </div>

              <div>
                <div className="mb-1 text-xs uppercase text-slate-400">Guest Menu URL</div>
                <div className="break-all rounded border border-slate-800 bg-slate-900 px-2.5 py-2 font-mono text-[11px] text-slate-300">
                  {guestUrl}
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={copyLink}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy Link"}
                </button>
                <a
                  href={qrData.qr_path}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open Guest Menu
                </a>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}