import {
  adminClient,
  json,
  normalizeEmail,
  normalizeUsername,
  publicClient,
  withCors,
} from "../_shared/supabase.ts";

const invalidCredentials = "Invalid email/username or password.";

function tooManyAttempts(seconds: number): Response {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return json({ error: `Too many failed sign-in attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` }, 429);
}

Deno.serve(withCors(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const body = await request.json();
    const identifier = typeof body?.identifier === "string" ? body.identifier.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!identifier || identifier.length > 254) {
      return json({ error: invalidCredentials }, 400);
    }

    const admin = adminClient();
    // Exact match only: staff emails and usernames are stored lower-case, and
    // `ilike` would treat % and _ in the input as wildcards.
    const lookup = identifier.includes("@")
      ? admin.from("staff_profiles").select("id,email,active").eq("email", normalizeEmail(identifier)).maybeSingle()
      : admin.from("staff_profiles").select("id,email,active").eq("username", normalizeUsername(identifier)).maybeSingle();
    const { data: profile, error: lookupError } = await lookup;
    if (lookupError) throw lookupError;

    // Throttle per account (so email and username share one counter), or per
    // typed identifier when no account matches.
    const throttleKey = profile?.id ?? identifier.toLowerCase();

    if (body?.action === "request-reset") {
      const { data: allowed } = await admin.rpc("staff_reset_request_allowed", { p_identifier: throttleKey });
      if (allowed === true && profile?.active) {
        await publicClient().auth.resetPasswordForEmail(profile.email, {
          // APP_URL is the deployed KITOMANGA app (set as an Edge Function secret).
          // When unset, Supabase falls back to the project's Site URL.
          redirectTo: Deno.env.get("APP_URL") || undefined,
        });
      }
      // Same answer whether or not the account exists or was throttled.
      return json({ success: true });
    }

    const { data: lockedSeconds } = await admin.rpc("staff_login_locked_seconds", { p_identifier: throttleKey });
    if (Number(lockedSeconds) > 0) return tooManyAttempts(Number(lockedSeconds));

    const fail = async () => {
      await admin.rpc("staff_login_record", { p_identifier: throttleKey, p_success: false });
      return json({ error: invalidCredentials }, 401);
    };

    if (!password || password.length > 256 || !profile) return await fail();

    const auth = publicClient();
    const { data, error } = await auth.auth.signInWithPassword({
      email: profile.email,
      password,
    });
    // Supabase checks the password before the ban, so user_banned means the
    // password was right but an Admin disabled the account.
    if (error && (error as { code?: string }).code === "user_banned") {
      return json({ error: "Your account is disabled. Please contact your administrator." }, 403);
    }
    if (error || !data.session || !data.user || data.user.id !== profile.id) return await fail();

    await admin.rpc("staff_login_record", { p_identifier: throttleKey, p_success: true });

    // Only someone who knows the password learns that the account is disabled.
    if (!profile.active) {
      await admin.rpc("revoke_staff_sessions", { p_user: profile.id });
      return json({ error: "Your account is disabled. Please contact your administrator." }, 403);
    }

    await admin
      .from("staff_profiles")
      .update({ last_login_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", profile.id);

    return json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_in: data.session.expires_in,
      token_type: data.session.token_type,
    });
  } catch {
    return json({ error: "Unable to sign in right now. Please try again." }, 500);
  }
}));
