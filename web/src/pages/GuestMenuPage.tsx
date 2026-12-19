import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  RESTAURANT_ID,
  SCALLOP_ID,
  WAGYU_ID,
  apiFetch,
} from "../lib/api";
import {
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  UtensilsCrossed,
} from "lucide-react";

interface MenuItem {
  id: string;
  name: string;
  course_number: number;
  station: string;
  price_inr: number;
  description: string;
  allergens: string[];
}

const MENU_ITEMS: MenuItem[] = [
  {
    id: SCALLOP_ID,
    name: "Seared Scallop Crudo",
    course_number: 1,
    station: "GARDE_MANGER",
    price_inr: 1450,
    description: "Hokkaido scallop, yuzu kosho, white soy emulsion, micro shiso.",
    allergens: ["Shellfish", "Soy"],
  },
  {
    id: WAGYU_ID,
    name: "Truffle A5 Wagyu",
    course_number: 2,
    station: "GRILL",
    price_inr: 4800,
    description: "Miyazaki A5 striploin, shaved Périgord black truffle, bone-marrow jus.",
    allergens: ["Dairy"],
  },
];

function extractSessionId(jwt: string): string | null {
  try {
    const payloadPart = jwt.split(".")[1];
    const decoded = JSON.parse(atob(payloadPart.replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof decoded.session_id === "string") return decoded.session_id;
    if (typeof decoded.sub === "string" && decoded.sub.startsWith("guest:")) {
      return decoded.sub.slice(6);
    }
    return null;
  } catch {
    return null;
  }
}

export function GuestMenuPage() {
  const { token = "" } = useParams();
  const [guestJwt, setGuestJwt] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [restaurantId, setRestaurantId] = useState<string>(RESTAURANT_ID);
  const [authError, setAuthError] = useState<string>("");
  const [loading, setLoading] = useState(true);

  const [cart, setCart] = useState<Record<string, number>>({});
  const [soldOutIds, setSoldOutIds] = useState<Record<string, boolean>>({});
  const [orderStatus, setOrderStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [placing, setPlacing] = useState(false);

  useEffect(() => {
    let active = true;
    async function exchange() {
      setLoading(true);
      setAuthError("");
      const res = await apiFetch<{
        access_token?: string;
        restaurant_id?: string;
        detail?: string;
      }>("/auth/guest/exchange", {
        method: "POST",
        body: JSON.stringify({ qr_token: token }),
      });

      if (!active) return;
      if (res.ok && res.data.access_token) {
        setGuestJwt(res.data.access_token);
        setRestaurantId(res.data.restaurant_id || RESTAURANT_ID);
        setSessionId(extractSessionId(res.data.access_token));
      } else {
        setAuthError(res.data.detail || "This QR link has expired or been rotated by your server.");
      }
      setLoading(false);
    }
    if (token) exchange();
    return () => {
      active = false;
    };
  }, [token]);

  function updateQty(itemId: string, delta: number) {
    if (soldOutIds[itemId]) return;
    setCart((prev) => {
      const next = Math.max(0, (prev[itemId] || 0) + delta);
      if (next === 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      return { ...prev, [itemId]: next };
    });
  }

  const totalCount = Object.values(cart).reduce((a, b) => a + b, 0);
  const totalInr = MENU_ITEMS.reduce(
    (sum, item) => sum + (cart[item.id] || 0) * item.price_inr,
    0
  );

  async function submitOrder() {
    if (!guestJwt || !sessionId || totalCount === 0) return;
    setPlacing(true);
    setOrderStatus(null);

    const items = Object.entries(cart).map(([menu_item_id, qty]) => {
      const found = MENU_ITEMS.find((m) => m.id === menu_item_id)!;
      return { menu_item_id, qty, course_number: found.course_number };
    });

    const res = await apiFetch<{ detail?: string; courses_created?: number }>(
      "/orders",
      {
        method: "POST",
        headers: { "Idempotency-Key": `guest-${Date.now()}` },
        body: JSON.stringify({
          session_id: sessionId,
          restaurant_id: restaurantId,
          items,
        }),
      },
      guestJwt
    );
    setPlacing(false);

    if (res.ok) {
      setOrderStatus({
        ok: true,
        msg: "Order sent to the kitchen! First course fires immediately; mains are paced for you.",
      });
      setCart({});
    } else if (res.status === 409) {
      const detail = (res.data.detail || "").toLowerCase();
      const hitItem = MENU_ITEMS.find((m) =>
        detail.includes(m.name.toLowerCase().split(" ")[0]) ||
        detail.includes(m.id.toLowerCase()) ||
        (detail.includes("wagyu") && m.id === WAGYU_ID) ||
        (detail.includes("scallop") && m.id === SCALLOP_ID)
      );
      if (hitItem) {
        setSoldOutIds((prev) => ({ ...prev, [hitItem.id]: true }));
        setCart((prev) => {
          const copy = { ...prev };
          delete copy[hitItem.id];
          return copy;
        });
      }
      setOrderStatus({
        ok: false,
        msg: `Sold out (86'd): ${res.data.detail || "One item just went out of stock."}`,
      });
    } else {
      setOrderStatus({
        ok: false,
        msg: `${res.status}: ${res.data.detail || "Could not submit order."}`,
      });
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 pb-24">
      <header className="rounded-2xl border border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 p-5 text-center">
        <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
          <UtensilsCrossed className="h-5 w-5" />
        </div>
        <h1 className="text-xl font-bold tracking-wide text-slate-100">L'Atelier Obsidian</h1>
        <p className="mt-1 text-xs text-slate-400">Tasting Menu · Verified Table Session</p>
        {guestJwt && (
          <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-950/70 px-3 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
            <ShieldCheck className="h-3.5 w-3.5" /> Verified QR Session
          </div>
        )}
      </header>

      {loading && (
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-8 text-center text-sm text-slate-400">
          Verifying your table QR token...
        </div>
      )}

      {!loading && authError && (
        <div className="space-y-2 rounded-xl border border-red-500/40 bg-red-950/30 p-5 text-center">
          <AlertTriangle className="mx-auto h-6 w-6 text-red-400" />
          <div className="text-sm font-semibold text-red-200">QR Session Invalid</div>
          <p className="text-xs text-red-300/90">{authError}</p>
        </div>
      )}

      {!loading && guestJwt && (
        <>
          {orderStatus && (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-3 text-xs ${
                orderStatus.ok
                  ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
                  : "border-amber-500/40 bg-amber-950/40 text-amber-200"
              }`}
            >
              {orderStatus.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              )}
              <span>{orderStatus.msg}</span>
            </div>
          )}

          <div className="space-y-3">
            {MENU_ITEMS.map((item) => {
              const is86 = !!soldOutIds[item.id];
              const qty = cart[item.id] || 0;
              return (
                <article
                  key={item.id}
                  className={`rounded-2xl border p-4 transition ${
                    is86
                      ? "border-slate-800 bg-slate-900/40 opacity-50"
                      : "border-slate-800 bg-slate-900"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                          Course {item.course_number}
                        </span>
                        {is86 && (
                          <span className="rounded bg-red-900/80 px-1.5 py-0.5 text-[10px] font-bold uppercase text-red-200">
                            86 · Sold Out
                          </span>
                        )}
                      </div>
                      <h2 className="mt-1.5 text-base font-bold text-slate-100">{item.name}</h2>
                      <p className="mt-1 text-xs leading-relaxed text-slate-400">
                        {item.description}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {item.allergens.map((a) => (
                          <span
                            key={a}
                            className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-sm font-bold tabular-nums text-amber-300">
                        ₹{item.price_inr.toLocaleString("en-IN")}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-800 pt-3">
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <Sparkles className="h-3 w-3" /> {item.station}
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        disabled={is86 || qty === 0}
                        onClick={() => updateQty(item.id, -1)}
                        className="h-8 w-8 rounded-lg bg-slate-800 text-sm font-bold text-slate-100 hover:bg-slate-700 disabled:opacity-40"
                      >
                        -
                      </button>
                      <span className="w-5 text-center text-sm font-bold tabular-nums">{qty}</span>
                      <button
                        disabled={is86}
                        onClick={() => updateQty(item.id, 1)}
                        className="h-8 w-8 rounded-lg bg-amber-600 text-sm font-bold text-white hover:bg-amber-500 disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {totalCount > 0 && (
            <div className="fixed inset-x-0 bottom-4 mx-auto max-w-md px-4">
              <button
                onClick={submitOrder}
                disabled={placing}
                className="flex w-full items-center justify-between rounded-2xl bg-amber-600 px-5 py-3.5 text-sm font-bold text-white shadow-xl shadow-black/50 hover:bg-amber-500 disabled:opacity-60"
              >
                <span className="inline-flex items-center gap-2">
                  <ShoppingBag className="h-4 w-4" />
                  {placing ? "Sending..." : `Send Order (${totalCount})`}
                </span>
                <span className="tabular-nums">₹{totalInr.toLocaleString("en-IN")}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}