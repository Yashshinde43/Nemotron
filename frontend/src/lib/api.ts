export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
export const DEMO_KEY = process.env.NEXT_PUBLIC_PAYWISE_KEY || "demo-kaveri-key";

export function getApiKey(): string {
  if (typeof window !== "undefined") {
    return window.localStorage.getItem("paywise_api_key") || DEMO_KEY;
  }
  return DEMO_KEY;
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set("X-PayWise-Key", getApiKey());
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, cache: "no-store" });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const detail =
      (data && typeof data === "object" && "detail" in data ? String((data as { detail: unknown }).detail) : null) ||
      `Request failed (${res.status})`;
    throw new Error(detail);
  }
  return data as T;
}

export function fmtINR(amount: number | null | undefined): string {
  if (amount == null || Number.isNaN(amount)) return "₹0.00";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function cleanMemoryText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/^\[[^\]]+\]\s*/i, "")
    .replace(/^Buyer:\s*[^.]+\.\s*/i, "")
    .trim();
}
