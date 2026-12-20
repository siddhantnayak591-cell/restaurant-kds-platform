import { useState } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  type AuthSession,
  RESTAURANT_ID,
  apiFetch,
  clearSession,
  loadSession,
  saveSession,
} from "./lib/api";
import { KdsStationPage } from "./pages/KdsStationPage";
import { AdminPage } from "./pages/AdminPage";
import { ServerPage } from "./pages/ServerPage";
import { GuestMenuPage } from "./pages/GuestMenuPage";
import { BillingPage } from "./pages/BillingPage";
import { SafetyPage } from "./pages/SafetyPage";
import { CopilotPage } from "./pages/CopilotPage";
import { LogOut, UtensilsCrossed } from "lucide-react";

function LoginScreen({ onLogin }: { onLogin: (s: AuthSession) => void }) {
  const [email, setEmail] = useState("manager@atelier.local");
  const [pin, setPin] = useState("1234");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await apiFetch<{
      access_token: string;
      role: string;
      station_code: string | null;
      restaurant_id: string;
      detail?: string;
    }>("/auth/staff/login", {
      method: "POST",
      body: JSON.stringify({ restaurant_id: RESTAURANT_ID, email, secret: pin }),
    });

    if (!res.ok) {
      setError(res.data.detail || "Invalid credentials");
      return;
    }

    const session: AuthSession = { ...res.data, email };
    saveSession(session);
    onLogin(session);

    if (session.role === "MANAGER" || session.role === "OWNER") {
      navigate("/admin");
    } else if (session.role === "CHEF" && session.station_code) {
      navigate(`/kds/${session.station_code.toLowerCase()}`);
    } else {
      navigate("/server");
    }
  }

  return (
    <div className="mx-auto mt-20 max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
      <div className="mb-5 flex items-center gap-3">
        <UtensilsCrossed className="h-6 w-6 text-amber-400" />
        <div>
          <h1 className="text-lg font-bold">L'Atelier Obsidian</h1>
          <p className="text-xs text-slate-400">Staff Terminal Sign-In (JWT RBAC)</p>
        </div>
      </div>

      <form onSubmit={submit} className="space-y-3">
        <select
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
          onChange={(e) => {
            const [em, p] = e.target.value.split("|");
            setEmail(em);
            setPin(p);
          }}
          defaultValue="manager@atelier.local|1234"
        >
          <option value="manager@atelier.local|1234">Manager (all access)</option>
          <option value="grill@atelier.local|2222">Chef — GRILL only</option>
          <option value="garde@atelier.local|3333">Chef — GARDE_MANGER only</option>
          <option value="expo@atelier.local|4444">Expo Lead</option>
        </select>

        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
          placeholder="Email"
        />
        <input
          type="password"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
          placeholder="4-digit PIN"
        />

        {error && <div className="text-xs text-red-400">{error}</div>}

        <button
          type="submit"
          className="w-full rounded-lg bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-500"
        >
          Sign In
        </button>
      </form>
    </div>
  );
}

function AppShell() {
  const [session, setSession] = useState<AuthSession | null>(() => loadSession());
  const location = useLocation();
  const isGuestRoute = location.pathname.startsWith("/t/");

  function handleLogout() {
    clearSession();
    setSession(null);
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {session && !isGuestRoute && (
        <nav className="border-b border-slate-800 bg-slate-900/90 px-4 py-3 print:hidden">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4 text-sm font-semibold">
              <span className="text-amber-400">L'Atelier Obsidian</span>
              <Link to="/server" className="text-slate-300 hover:text-white">Server &amp; QR</Link>
              <Link to="/kds/grill" className="text-slate-300 hover:text-white">KDS: GRILL</Link>
              <Link to="/kds/garde_manger" className="text-slate-300 hover:text-white">KDS: GARDE_MANGER</Link>
              <Link to="/billing" className="text-slate-300 hover:text-white">Billing &amp; GST</Link>
              <Link to="/safety" className="text-slate-300 hover:text-white">Safety &amp; DPDP</Link>
              <Link to="/copilot" className="text-slate-300 hover:text-white">AI Copilot</Link>
              <Link to="/admin" className="text-slate-300 hover:text-white">Admin</Link>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="rounded-full bg-blue-900/60 px-2.5 py-1 font-bold text-blue-200">
                {session.role}
                {session.station_code ? ` (${session.station_code})` : ""}
              </span>
              <button
                onClick={handleLogout}
                className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-slate-300 hover:bg-slate-700"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign Out
              </button>
            </div>
          </div>
        </nav>
      )}

      <main className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/t/:token" element={<GuestMenuPage />} />
          <Route
            path="/login"
            element={<LoginScreen onLogin={(s) => setSession(s)} />}
          />
          <Route
            path="/server"
            element={session ? <ServerPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="/kds/:station"
            element={session ? <KdsStationPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="/billing"
            element={session ? <BillingPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="/safety"
            element={session ? <SafetyPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="/copilot"
            element={session ? <CopilotPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="/admin"
            element={session ? <AdminPage session={session} /> : <Navigate to="/login" replace />}
          />
          <Route
            path="*"
            element={<Navigate to={session ? "/admin" : "/login"} replace />}
          />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  );
}