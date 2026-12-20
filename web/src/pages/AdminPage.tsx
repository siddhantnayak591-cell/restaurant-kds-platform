import { useEffect, useState } from "react";
import { type AuthSession, apiFetch } from "../lib/api";
import { BarChart3, PackageCheck, RefreshCw } from "lucide-react";

interface Ingredient {
  id: string;
  name: string;
  unit?: string;
  stock_qty: number;
  low_threshold: number;
  is_low: boolean;
}

interface StationMetric {
  station_code: string;
  total_tickets: number;
  avg_prep_secs: number;
  p90_prep_secs: number;
}

interface AnalyticsResponse {
  bottleneck_station: string | null;
  stations: StationMetric[];
  detail?: string;
}

export function AdminPage({ session }: { session: AuthSession }) {
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [draftQty, setDraftQty] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string>("");

  async function loadAll() {
    const [ingRes, anaRes] = await Promise.all([
      apiFetch<{ ingredients?: Ingredient[]; detail?: string }>(
        "/inventory/ingredients",
        {},
        session.access_token
      ),
      apiFetch<AnalyticsResponse>(
        `/analytics/stations?restaurant_id=${session.restaurant_id}&lookback_days=7`,
        {},
        session.access_token
      ),
    ]);

    if (ingRes.ok && ingRes.data.ingredients) {
      setIngredients(ingRes.data.ingredients);
    } else {
      setMsg(`Inventory error (${ingRes.status}): ${ingRes.data.detail || "Failed"}`);
    }

    if (anaRes.ok) {
      setAnalytics(anaRes.data);
    } else {
      setMsg(`Analytics (${anaRes.status}): ${anaRes.data.detail || "Unauthorized"}`);
    }
  }

  useEffect(() => {
    loadAll();
  }, [session.access_token]);

  async function handleRestock(ing: Ingredient) {
    const qty = Number(draftQty[ing.id] ?? ing.stock_qty + 10);
    const res = await apiFetch<{ cleared_86_keys?: string[]; detail?: string }>(
      `/inventory/ingredients/${ing.id}/restock`,
      {
        method: "PATCH",
        body: JSON.stringify({ new_stock_qty: qty }),
      },
      session.access_token
    );
    if (res.ok) {
      setMsg(
        `Restocked ${ing.name} -> ${qty}. Cleared ${res.data.cleared_86_keys?.length ?? 0} Redis 86 key(s).`
      );
      loadAll();
    } else {
      setMsg(`${res.status}: ${res.data.detail || "Restock failed"}`);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Manager Console — Inventory &amp; p90 Bottlenecks</h1>
        <button
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {msg && (
        <div className="rounded-lg border border-sky-500/40 bg-sky-950/30 px-4 py-2 text-sm text-sky-200">
          {msg}
        </div>
      )}

      {/* Inventory Restock Table */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div className="mb-3 flex items-center gap-2 font-semibold text-amber-400">
          <PackageCheck className="h-4 w-4" /> Raw Ingredient Stock &amp; Instant 86 Reset
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-4">Ingredient</th>
                <th className="py-2 pr-4">Stock</th>
                <th className="py-2 pr-4">Low Threshold</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2">Restock To</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {ingredients.map((ing) => (
                <tr key={ing.id}>
                  <td className="py-3 pr-4 font-medium text-slate-100">{ing.name}</td>
                  <td className="py-3 pr-4 tabular-nums">
                    {ing.stock_qty} {ing.unit || ""}
                  </td>
                  <td className="py-3 pr-4 tabular-nums text-slate-400">{ing.low_threshold}</td>
                  <td className="py-3 pr-4">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        ing.is_low
                          ? "bg-red-900/60 text-red-300"
                          : "bg-emerald-900/60 text-emerald-300"
                      }`}
                    >
                      {ing.is_low ? "LOW / 86 RISK" : "OK"}
                    </span>
                  </td>
                  <td className="py-3">
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        value={draftQty[ing.id] ?? ing.stock_qty}
                        onChange={(e) =>
                          setDraftQty((prev) => ({ ...prev, [ing.id]: e.target.value }))
                        }
                        className="w-24 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs tabular-nums"
                      />
                      <button
                        onClick={() => handleRestock(ing)}
                        className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        Restock &amp; Clear 86
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Station Analytics */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div className="mb-3 flex items-center gap-2 font-semibold text-sky-400">
          <BarChart3 className="h-4 w-4" /> Station Prep Bottlenecks (Last 7 Days)
        </div>
        {analytics?.stations?.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {analytics.stations.map((s) => {
              const isBottleneck = s.station_code === analytics.bottleneck_station;
              return (
                <div
                  key={s.station_code}
                  className={`rounded-lg border p-3 ${
                    isBottleneck
                      ? "border-amber-500 bg-amber-950/20"
                      : "border-slate-700 bg-slate-950"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold">{s.station_code}</span>
                    {isBottleneck && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                        BOTTLENECK
                      </span>
                    )}
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-slate-400">
                    <div>
                      <div>Tickets</div>
                      <div className="text-base font-bold text-slate-100">{s.total_tickets}</div>
                    </div>
                    <div>
                      <div>Avg (s)</div>
                      <div className="text-base font-bold text-slate-100">{s.avg_prep_secs}</div>
                    </div>
                    <div>
                      <div>p90 (s)</div>
                      <div className="text-base font-bold text-amber-300">{s.p90_prep_secs}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-slate-400">No completed ticket metrics yet.</p>
        )}
      </section>
    </div>
  );
}