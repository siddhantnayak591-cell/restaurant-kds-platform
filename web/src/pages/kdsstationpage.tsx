import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { io, type Socket } from "socket.io-client";
import { API_BASE, type AuthSession, apiFetch } from "../lib/api";
import { CheckCircle2, Flame, Keyboard, Play, Wifi, WifiOff } from "lucide-react";

interface TicketItem {
  name: string;
  qty: number;
  modifiers?: string[];
}

interface Ticket {
  ticket_id: string;
  course_id: string;
  course_number: number;
  station_code: string;
  items: TicketItem[];
  status: "QUEUED" | "PREPPING" | "READY";
  receivedAt: number;
}

export function KdsStationPage({ session }: { session: AuthSession }) {
  const { station = "GRILL" } = useParams();
  const stationCode = station.toUpperCase();

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [wsStatus, setWsStatus] = useState<"connecting" | "connected" | "error">("connecting");
  const [notice, setNotice] = useState<string>("");
  const [now, setNow] = useState<number>(Date.now());
  const socketRef = useRef<Socket | null>(null);

  // Tick every second for live SLA timers
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Connect authenticated Socket.IO & join station room
  useEffect(() => {
    setWsStatus("connecting");
    const s = io(API_BASE, {
      transports: ["websocket"],
      auth: { token: session.access_token },
    });
    socketRef.current = s;

    s.on("connect", () => {
      setWsStatus("connected");
      s.emit("join_room", { station_code: stationCode }, (ack: { ok?: boolean; error?: string }) => {
        if (ack && ack.ok === false) {
          setNotice(ack.error || "Forbidden room");
        }
      });
    });

    s.on("connect_error", (err) => {
      setWsStatus("error");
      setNotice(`Socket rejected: ${err.message}`);
    });

    s.on("TICKET_FIRED", (payload: Omit<Ticket, "status" | "receivedAt">) => {
      if (payload.station_code !== stationCode) return;
      setTickets((prev) => [
        { ...payload, status: "QUEUED", receivedAt: Date.now() },
        ...prev,
      ]);
      setSelectedIdx(0);
    });

    s.on("TICKET_UPDATED", (payload: { ticket_id: string; status: Ticket["status"] }) => {
      setTickets((prev) =>
        prev.map((t) => (t.ticket_id === payload.ticket_id ? { ...t, status: payload.status } : t))
      );
    });

    return () => {
      s.disconnect();
    };
  }, [session.access_token, stationCode]);

  async function advanceTicket(ticket: Ticket, newStatus: "PREPPING" | "READY") {
    const res = await apiFetch<{ detail?: string }>(
      `/tickets/${ticket.ticket_id}/status`,
      {
        method: "PATCH",
        body: JSON.stringify({
          restaurant_id: session.restaurant_id,
          new_status: newStatus,
        }),
      },
      session.access_token
    );
    if (res.ok) {
      setTickets((prev) =>
        prev.map((t) => (t.ticket_id === ticket.ticket_id ? { ...t, status: newStatus } : t))
      );
      setNotice(`Course ${ticket.course_number} -> ${newStatus}`);
    } else {
      setNotice(`${res.status}: ${res.data.detail || "Action failed"}`);
    }
  }

  // USB / Bluetooth bump-bar keybindings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (tickets.length === 0) return;
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

      if (e.key === "ArrowRight") {
        setSelectedIdx((i) => Math.min(i + 1, tickets.length - 1));
      } else if (e.key === "ArrowLeft") {
        setSelectedIdx((i) => Math.max(i - 1, 0));
      } else if (e.key === " ") {
        e.preventDefault();
        const active = tickets[selectedIdx];
        if (active && active.status === "QUEUED") advanceTicket(active, "PREPPING");
      } else if (e.key === "Enter") {
        e.preventDefault();
        const active = tickets[selectedIdx];
        if (active && active.status !== "READY") advanceTicket(active, "READY");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  function slaBorder(elapsedSec: number, status: Ticket["status"]) {
    if (status === "READY") return "border-emerald-500 bg-emerald-950/30";
    if (elapsedSec >= 60) return "border-red-500 bg-red-950/30";
    if (elapsedSec >= 30) return "border-amber-400 bg-amber-950/30";
    return "border-sky-400 bg-slate-900";
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900 px-4 py-3">
        <div className="flex items-center gap-3">
          <Flame className="h-5 w-5 text-amber-400" />
          <h1 className="text-lg font-bold tracking-wide">STATION: {stationCode}</h1>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-800 px-2.5 py-0.5 text-xs">
            {wsStatus === "connected" ? (
              <><Wifi className="h-3.5 w-3.5 text-emerald-400" /> Live (JWT)</>
            ) : (
              <><WifiOff className="h-3.5 w-3.5 text-amber-400" /> {wsStatus}</>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Keyboard className="h-4 w-4 text-sky-400" />
          <span><kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">←/→</kbd> Select</span>
          <span><kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">Space</kbd> Start</span>
          <span><kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">Enter</kbd> Bump Ready</span>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-sm text-amber-300">
          {notice}
        </div>
      )}

      {tickets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 py-20 text-center text-sm text-slate-400">
          Waiting for fired tickets on <strong className="text-slate-200">{stationCode}</strong>...
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tickets.map((t, idx) => {
            const elapsedSec = Math.max(0, Math.floor((now - t.receivedAt) / 1000));
            const selected = idx === selectedIdx;
            return (
              <div
                key={t.ticket_id}
                onClick={() => setSelectedIdx(idx)}
                className={`cursor-pointer rounded-xl border-l-4 p-4 transition ${slaBorder(
                  elapsedSec,
                  t.status
                )} ${selected ? "ring-2 ring-sky-400" : "border border-slate-700"}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-100">Course {t.course_number}</span>
                  <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-amber-300">
                    {t.status} · {elapsedSec}s
                  </span>
                </div>

                <ul className="my-3 space-y-1 text-sm text-slate-200">
                  {t.items.map((item, i) => (
                    <li key={i} className="font-medium">
                      {item.qty}× {item.name}
                    </li>
                  ))}
                </ul>

                <div className="flex gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      advanceTicket(t, "PREPPING");
                    }}
                    disabled={t.status !== "QUEUED"}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5" /> Start
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      advanceTicket(t, "READY");
                    }}
                    disabled={t.status === "READY"}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Bump Ready
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}