export const API_BASE = "http://127.0.0.1:8000";
export const RESTAURANT_ID = "11111111-1111-1111-1111-111111111111";
export const DEMO_SESSION_ID = "22222222-2222-2222-2222-222222222222";
export const WAGYU_ID = "44444444-4444-4444-4444-444444444441";
export const SCALLOP_ID = "44444444-4444-4444-4444-444444444442";

export interface AuthSession {
  access_token: string;
  role: string;
  station_code: string | null;
  restaurant_id: string;
  email: string;
}

const STORAGE_KEY = "atelier_auth_session";

export function saveSession(session: AuthSession) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

export function loadSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function clearSession() {
  localStorage.removeItem(STORAGE_KEY);
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<{ ok: boolean; status: number; data: T }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = (await res.json()) as T;
  return { ok: res.ok, status: res.status, data };
}