import { createClient } from "npm:@supabase/supabase-js@2.112.2";

// Set ALLOWED_ORIGIN as an Edge Function secret to restrict browser calls to
// the deployed app. It may list several origins separated by commas, e.g.
// "https://app.example.com,https://example.vercel.app". "*" is only the
// fallback when the secret is unset.
const allowedOrigins = (Deno.env.get("ALLOWED_ORIGIN") || "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": allowedOrigins[0] || "*",
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** CORS headers for this request: echoes the caller's origin only when it is allowed. */
export function corsFor(request: Request): Record<string, string> {
  if (!allowedOrigins.length) return corsHeaders;
  const origin = (request.headers.get("Origin") || "").replace(/\/+$/, "");
  return { ...corsHeaders, "Access-Control-Allow-Origin": allowedOrigins.includes(origin) ? origin : allowedOrigins[0] };
}

/** Wraps a handler so every response (including errors) carries per-request CORS headers. */
export function withCors(handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    const cors = corsFor(request);
    if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
    const response = await handler(request);
    for (const [key, value] of Object.entries(cors)) response.headers.set(key, value);
    return response;
  };
}

/** The session id (`session_id` claim) of an already-verified access token. */
export function sessionIdFromToken(token: string): string | null {
  try {
    const payload = token.split(".")[1] ?? "";
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const sessionId = JSON.parse(json)?.session_id;
    return typeof sessionId === "string" ? sessionId : null;
  } catch {
    return null;
  }
}

export function envKey(collectionName: string, legacyName: string): string {
  const collection = Deno.env.get(collectionName);
  if (collection) {
    try {
      const parsed = JSON.parse(collection) as Record<string, string>;
      if (parsed.default) return parsed.default;
      const first = Object.values(parsed)[0];
      if (first) return first;
    } catch {
      return collection;
    }
  }

  const legacy = Deno.env.get(legacyName);
  if (!legacy) throw new Error(`Missing ${collectionName} / ${legacyName}.`);
  return legacy;
}

export function adminClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

export function publicClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    envKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
}

/** Acts as the signed-in staff member: Row Level Security and role checks apply. */
export function userClient(accessToken: string) {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    envKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"),
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    },
  );
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeUsername(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function passwordError(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 8) return "Password must be at least 8 characters.";
  if (!/[A-Z]/.test(password)) return "Password must include an uppercase letter.";
  if (!/[a-z]/.test(password)) return "Password must include a lowercase letter.";
  if (!/[0-9]/.test(password)) return "Password must include a number.";
  if (!/[^A-Za-z0-9]/.test(password)) return "Password must include a special character.";
  return null;
}

export function validUsername(username: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(username);
}

export function validRole(role: unknown): role is "Admin" | "Manager" | "Operations Staff" {
  return role === "Admin" || role === "Manager" || role === "Operations Staff";
}
