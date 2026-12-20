import { useEffect, useState } from "react";
import { type AuthSession, apiFetch } from "../lib/api";
import {
  Bot,
  Send,
  Sparkles,
  TrendingUp,
  Package,
  RefreshCw,
} from "lucide-react";

interface DishForecast {
  menu_item_id: string;
  name: string;
  station_code: string;
  observed_qty: number;
  forecast_qty: number;
  projected_revenue_inr: number;
}

interface IngredientForecast {
  ingredient_id: string;
  name: string;
  unit: string;
  current_stock: number;
  required_for_service: number;
  purchase_qty: number;
  status: "SHORTAGE" | "TIGHT" | "READY";
}

interface ForecastResponse {
  demand_multiplier: number;
  safety_buffer_pct: number;
  total_projected_revenue_inr: number;
  shortage_count: number;
  dishes: DishForecast[];
  ingredients: IngredientForecast[];
}

interface CopilotResponse {
  intent: string;
  answer: string;
  metrics: { label: string; value: string }[];
  sources: string[];
  detail?: string;
}

const QUICK_PROMPTS = [
  "What needs restocking tonight?",
  "What's our revenue and GST collected?",
  "Which station is the bottleneck?",
  "Show DPDP privacy and audit summary",
];

function inr(v: number) {
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function CopilotPage({ session }: { session: AuthSession }) {
  const [multiplier, setMultiplier] = useState(1.2);
  const [bufferPct, setBufferPct] = useState(15);
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [question, setQuestion] = useState(QUICK_PROMPTS[0]);
  const [reply, setReply] = useState<CopilotResponse | null>(null);
  const [asking, setAsking] = useState(false);

  async function loadForecast() {
    setLoading(true);
    const res = await apiFetch<ForecastResponse>(
      `/copilot/forecast?demand_multiplier=${multiplier}&safety_buffer_pct=${bufferPct}`,
      {},
      session.access_token
    );
    if (res.ok) setForecast(res.data);
    setLoading(false);
  }

  useEffect(() => {
    loadForecast();
  }, [session.access_token, multiplier, bufferPct]);

  async function askCopilot(customQ?: string) {
    const q = (customQ ?? question).trim();
    if (!q) return;
    setQuestion(q);
    setAsking(true);
    const res = await apiFetch<CopilotResponse>(
      "/copilot/ask",
      {
        method: "POST",
        body: JSON.stringify({ question: q }),
      },
      session.access_token
    );
    setAsking(false);
    if (res.ok) {
      setReply(res.data);
    } else {
      setReply({
        intent: "ERROR",
        answer: `${res.status}: ${res.data.detail || "Only Manager/Owner roles can query Copilot."}`,
        metrics: [],
        sources: [],
      });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">AI Prep Forecasting &amp; Owner Copilot</h1>
          <p className="text-xs text-slate-400">
            SQL-grounded forecasts from live orders &amp; recipe BOM · Zero hallucinated metrics
          </p>
        </div>
        <button
          onClick={loadForecast}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold hover:bg-slate-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {/* Owner Copilot */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex items-center gap-2 font-semibold text-amber-400">
          <Bot className="h-4 w-4" /> Owner Operations Copilot
        </div>

        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((p) => (
            <button
              key={p}
              onClick={() => askCopilot(p)}
              className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs text-slate-300 hover:border-amber-500 hover:text-amber-300"
            >
              {p}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && askCopilot()}
            placeholder="Ask about revenue, GST, bottlenecks, low stock, or DPDP..."
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
          />
          <button
            onClick={() => askCopilot()}
            disabled={asking}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" /> {asking ? "Querying..." : "Ask"}
          </button>
        </div>

        {reply && (
          <div className="space-y-3 rounded-xl border border-sky-500/30 bg-slate-950 p-4">
            <div className="flex items-center justify-between text-[11px]">
              <span className="inline-flex items-center gap-1 font-bold uppercase text-sky-400">
                <Sparkles className="h-3.5 w-3.5" /> {reply.intent}
              </span>
              {reply.sources.length > 0 && (
                <span className="font-mono text-slate-500">
                  Sources: {reply.sources.join(", ")}
                </span>
              )}
            </div>
            <p className="text-sm leading-relaxed text-slate-100">{reply.answer}</p>
            {reply.metrics.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {reply.metrics.map((m) => (
                  <div
                    key={m.label}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                  >
                    <div className="text-[10px] uppercase text-slate-400">{m.label}</div>
                    <div className="text-sm font-bold tabular-nums text-amber-300">{m.value}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Prep Forecasting Controls & Tables */}
      {forecast && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sky-400">
                <TrendingUp className="h-4 w-4" /> Demand Forecast
              </div>
              <span className="text-xs font-bold tabular-nums text-emerald-300">
                Proj. Rev: {inr(forecast.total_projected_revenue_inr)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-4 rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs">
              <label className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-400">Rush Multiplier</span>
                  <span className="font-bold text-amber-300">{multiplier.toFixed(1)}×</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={3.0}
                  step={0.1}
                  value={multiplier}
                  onChange={(e) => setMultiplier(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
              </label>
              <label className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-400">Safety Buffer</span>
                  <span className="font-bold text-amber-300">{bufferPct}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={5}
                  value={bufferPct}
                  onChange={(e) => setBufferPct(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </label>
            </div>

            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 uppercase text-slate-400">
                <tr>
                  <th className="py-2">Dish</th>
                  <th className="py-2 text-right">Sold</th>
                  <th className="py-2 text-right">Forecast</th>
                  <th className="py-2 text-right">Proj. Rev</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {forecast.dishes.map((d) => (
                  <tr key={d.menu_item_id}>
                    <td className="py-2.5 font-medium text-slate-100">{d.name}</td>
                    <td className="py-2.5 text-right tabular-nums text-slate-400">{d.observed_qty}</td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-amber-300">{d.forecast_qty}</td>
                    <td className="py-2.5 text-right tabular-nums text-emerald-300">
                      {inr(d.projected_revenue_inr)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-amber-400">
                <Package className="h-4 w-4" /> BOM Prep &amp; Purchase List
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  forecast.shortage_count > 0
                    ? "bg-red-900/70 text-red-300"
                    : "bg-emerald-900/70 text-emerald-300"
                }`}
              >
                {forecast.shortage_count} Shortage(s)
              </span>
            </div>

            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 uppercase text-slate-400">
                <tr>
                  <th className="py-2">Ingredient</th>
                  <th className="py-2 text-right">Stock</th>
                  <th className="py-2 text-right">Needed</th>
                  <th className="py-2 text-right">Buy</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {forecast.ingredients.map((i) => (
                  <tr key={i.ingredient_id}>
                    <td className="py-2.5 font-medium text-slate-100">{i.name}</td>
                    <td className="py-2.5 text-right tabular-nums text-slate-400">
                      {i.current_stock} {i.unit}
                    </td>
                    <td className="py-2.5 text-right tabular-nums">
                      {i.required_for_service} {i.unit}
                    </td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-amber-300">
                      {i.purchase_qty > 0 ? `+${i.purchase_qty} ${i.unit}` : "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          i.status === "SHORTAGE"
                            ? "bg-red-900/70 text-red-300"
                            : i.status === "TIGHT"
                            ? "bg-amber-900/70 text-amber-300"
                            : "bg-emerald-900/70 text-emerald-300"
                        }`}
                      >
                        {i.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}