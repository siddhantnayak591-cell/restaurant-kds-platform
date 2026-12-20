import { useEffect, useState } from "react";
import { DEMO_SESSION_ID, type AuthSession, apiFetch } from "../lib/api";
import {
  CheckCircle2,
  CreditCard,
  FileText,
  Printer,
  ReceiptIndianRupee,
  RefreshCw,
  ShieldAlert,
  Split,
} from "lucide-react";

interface LineItem {
  name: string;
  course_number: number;
  qty: number;
  unit_price_inr: number;
  line_total_inr: number;
}

interface PaymentRow {
  id: string;
  method: "UPI" | "CARD" | "CASH" | "RAZORPAY_MOCK";
  amount_inr: number;
  tip_inr: number;
  reference_code: string | null;
  recorded_by: string | null;
  created_at: string;
}

interface CheckResponse {
  check_id: string;
  session_id: string;
  status: "OPEN" | "PARTIALLY_PAID" | "PAID" | "VOIDED";
  invoice_number: string | null;
  sac_code: string;
  items: LineItem[];
  subtotal_inr: number;
  service_charge_inr: number;
  cgst_2_5_inr: number;
  sgst_2_5_inr: number;
  total_inr: number;
  paid_inr: number;
  tips_inr: number;
  balance_due_inr: number;
  equal_splits: Record<string, number>;
  payments: PaymentRow[];
  detail?: string;
}

interface AuditLogRow {
  id: string;
  actor_id: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: Record<string, unknown>;
  created_at: string;
}

function inr(v: number) {
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function BillingPage({ session }: { session: AuthSession }) {
  const [sessionId, setSessionId] = useState(DEMO_SESSION_ID);
  const [serviceChargePct, setServiceChargePct] = useState<number>(0);
  const [check, setCheck] = useState<CheckResponse | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [method, setMethod] = useState<"UPI" | "CARD" | "CASH" | "RAZORPAY_MOCK">("UPI");
  const [payAmount, setPayAmount] = useState<string>("");
  const [tipAmount, setTipAmount] = useState<string>("0");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadCheckAndLogs() {
    setLoading(true);
    const checkRes = await apiFetch<CheckResponse>(
      `/billing/sessions/${sessionId}/check?service_charge_pct=${serviceChargePct}`,
      {},
      session.access_token
    );
    if (checkRes.ok) {
      setCheck(checkRes.data);
      if (checkRes.data.balance_due_inr > 0) {
        setPayAmount(String(checkRes.data.balance_due_inr));
      } else {
        setPayAmount("0");
      }
    } else {
      setMsg({ ok: false, text: `${checkRes.status}: ${checkRes.data.detail || "Failed to load check"}` });
    }

    if (session.role === "MANAGER" || session.role === "OWNER") {
      const logRes = await apiFetch<{ logs?: AuditLogRow[] }>(
        "/billing/audit-logs?limit=15",
        {},
        session.access_token
      );
      if (logRes.ok && logRes.data.logs) {
        setAuditLogs(logRes.data.logs);
      }
    }
    setLoading(false);
  }

  useEffect(() => {
    loadCheckAndLogs();
  }, [session.access_token, serviceChargePct]);

  async function recordPayment() {
    if (!check) return;
    const amt = Number(payAmount);
    const tip = Number(tipAmount || 0);
    if (!amt || amt <= 0) {
      setMsg({ ok: false, text: "Enter a payment amount greater than 0." });
      return;
    }

    const res = await apiFetch<{
      payment_id?: string;
      check_status?: string;
      invoice_number?: string | null;
      balance_due_inr?: number;
      detail?: string;
    }>(
      `/billing/checks/${check.check_id}/payments`,
      {
        method: "POST",
        headers: { "Idempotency-Key": `pay-${check.check_id}-${Date.now()}` },
        body: JSON.stringify({
          method,
          amount_inr: amt,
          tip_inr: tip,
        }),
      },
      session.access_token
    );

    if (res.ok) {
      setMsg({
        ok: true,
        text: res.data.invoice_number
          ? `Settled in full! GST Invoice ${res.data.invoice_number} issued.`
          : `Recorded ${method} payment of ${inr(amt)}. Remaining balance: ${inr(res.data.balance_due_inr ?? 0)}.`,
      });
      setTipAmount("0");
      loadCheckAndLogs();
    } else {
      setMsg({ ok: false, text: `${res.status}: ${res.data.detail || "Payment failed"}` });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl font-bold">Billing, Split Checks &amp; GST Invoicing</h1>
          <p className="text-xs text-slate-400">
            SAC 996331 · 2.5% CGST + 2.5% SGST · Idempotent payment recording
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value.trim())}
            className="w-64 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
            title="Table Session ID"
          />
          <select
            value={serviceChargePct}
            onChange={(e) => setServiceChargePct(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs"
          >
            <option value={0}>Service Charge: 0%</option>
            <option value={5}>Service Charge: 5%</option>
            <option value={10}>Service Charge: 10%</option>
          </select>
          <button
            onClick={loadCheckAndLogs}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 font-semibold hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
          >
            <Printer className="h-3.5 w-3.5" /> Print Invoice
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm print:hidden ${
            msg.ok
              ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
              : "border-red-500/40 bg-red-950/30 text-red-200"
          }`}
        >
          {msg.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <ShieldAlert className="h-4 w-4 text-red-400" />}
          <span>{msg.text}</span>
        </div>
      )}

      {check && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Itemized GST Tax Invoice */}
          <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center gap-2 font-semibold text-amber-400">
                  <FileText className="h-4 w-4" /> Tax Invoice — L'Atelier Obsidian
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  Invoice: <span className="font-mono text-slate-200">{check.invoice_number || "DRAFT-OPEN"}</span>
                  {" "}· SAC <span className="font-mono">{check.sac_code}</span>
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  check.status === "PAID"
                    ? "bg-emerald-900/70 text-emerald-300"
                    : check.status === "PARTIALLY_PAID"
                    ? "bg-amber-900/70 text-amber-300"
                    : "bg-sky-900/70 text-sky-300"
                }`}
              >
                {check.status}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Rate</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {check.items.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-xs text-slate-500">
                        No active orders on this table session yet.
                      </td>
                    </tr>
                  ) : (
                    check.items.map((item, idx) => (
                      <tr key={idx}>
                        <td className="py-2.5 font-medium text-slate-100">
                          {item.name}
                          <span className="ml-2 text-[10px] text-slate-500">C{item.course_number}</span>
                        </td>
                        <td className="py-2.5 text-right tabular-nums">{item.qty}</td>
                        <td className="py-2.5 text-right tabular-nums text-slate-400">{inr(item.unit_price_inr)}</td>
                        <td className="py-2.5 text-right tabular-nums">{inr(item.line_total_inr)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5 border-t border-slate-800 pt-3 text-xs">
              <div className="flex justify-between text-slate-300">
                <span>Subtotal</span>
                <span className="tabular-nums">{inr(check.subtotal_inr)}</span>
              </div>
              {check.service_charge_inr > 0 && (
                <div className="flex justify-between text-slate-300">
                  <span>Service Charge ({serviceChargePct}%)</span>
                  <span className="tabular-nums">{inr(check.service_charge_inr)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-400">
                <span>CGST (2.5%)</span>
                <span className="tabular-nums">{inr(check.cgst_2_5_inr)}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>SGST (2.5%)</span>
                <span className="tabular-nums">{inr(check.sgst_2_5_inr)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-800 pt-2 text-base font-bold text-amber-300">
                <span>Grand Total</span>
                <span className="tabular-nums">{inr(check.total_inr)}</span>
              </div>
              <div className="flex justify-between text-xs text-emerald-300">
                <span>Paid to Date (incl. {inr(check.tips_inr)} tips)</span>
                <span className="tabular-nums">{inr(check.paid_inr)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-slate-100">
                <span>Balance Due</span>
                <span className="tabular-nums">{inr(check.balance_due_inr)}</span>
              </div>
            </div>
          </section>

          {/* Split Check & Payment Terminal */}
          <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5 print:hidden">
            <div className="flex items-center gap-2 font-semibold text-sky-400">
              <CreditCard className="h-4 w-4" /> Split Check &amp; Record Payment
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Split className="h-3.5 w-3.5 text-amber-400" /> Quick Equal Split
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(["2", "3", "4"] as const).map((ways) => (
                  <button
                    key={ways}
                    disabled={check.balance_due_inr <= 0}
                    onClick={() => setPayAmount(String(check.equal_splits[ways] ?? 0))}
                    className="rounded-lg border border-slate-700 bg-slate-900 py-2 text-center hover:border-amber-500 disabled:opacity-40"
                  >
                    <div className="text-[10px] text-slate-400">{ways}-Way Split</div>
                    <div className="text-xs font-bold tabular-nums text-amber-300">
                      {inr(check.equal_splits[ways] ?? 0)}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-400">Payment Method</label>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as PaymentRow["method"])}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="UPI">UPI</option>
                  <option value="CARD">Card</option>
                  <option value="CASH">Cash</option>
                  <option value="RAZORPAY_MOCK">Razorpay (Demo)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Tip (₹)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={tipAmount}
                  onChange={(e) => setTipAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">Amount to Charge (₹)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>

            <button
              onClick={recordPayment}
              disabled={check.status === "PAID" || check.balance_due_inr <= 0}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 py-2.5 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <ReceiptIndianRupee className="h-4 w-4" />
              {check.status === "PAID" ? "Check Fully Settled" : "Record Split Payment"}
            </button>

            {check.payments.length > 0 && (
              <div className="space-y-2 border-t border-slate-800 pt-3">
                <div className="text-xs font-semibold uppercase text-slate-400">Recorded Payments</div>
                {check.payments.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-sky-300">{p.method}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-500">{p.reference_code}</span>
                    </div>
                    <span className="font-bold tabular-nums text-emerald-300">
                      {inr(p.amount_inr)}
                      {p.tip_inr > 0 ? ` (+${inr(p.tip_inr)} tip)` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Manager/Owner Immutable Audit Log Feed */}
      {(session.role === "MANAGER" || session.role === "OWNER") && (
        <section className="rounded-xl border border-slate-800 bg-slate-900 p-5 print:hidden">
          <div className="mb-3 flex items-center gap-2 font-semibold text-amber-400">
            <ShieldAlert className="h-4 w-4" /> Immutable Financial Audit Log
          </div>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No billing events recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 uppercase text-slate-400">
                  <tr>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Details</th>
                    <th className="py-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 pr-3 font-mono font-semibold text-emerald-300">{log.action}</td>
                      <td className="py-2 pr-3 text-slate-300">{log.actor_role}</td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-slate-400">
                        {JSON.stringify(log.details)}
                      </td>
                      <td className="py-2 whitespace-nowrap text-slate-500">
                        {new Date(log.created_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}