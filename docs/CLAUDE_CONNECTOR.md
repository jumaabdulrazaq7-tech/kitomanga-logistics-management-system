# Claude connector

Lets an Admin or Manager work in the live app by telling Claude what to do.

## Switch it on (once)

1. Deploy the app (runs migration `20261229200000_claude_entries.sql`).
2. Deploy the function: `supabase functions deploy claude-mcp` (gateway JWT check
   off, see `supabase/config.toml`; the function checks the token itself).
3. Supabase dashboard, Authentication > URL Configuration: Site URL must be the
   app's address, `https://app.kitomangalogistics.com`.
4. Supabase dashboard, Authentication > OAuth Server: enable it, set the
   authorization path to `/oauth/consent`, and allow dynamic client registration.
   Dynamic registration lets any program *ask*; the consent page only lets
   `claude.ai` and `claude.com` receive a sign-in, and only for Admins and Managers.

## Connect (each person)

App > Administration > Work with Claude shows the address and the steps.
Disconnect on the same screen; disabling a staff account also stops it.

## How it is kept safe

- Calls run with the person's own access token, so Row Level Security and the
  role checks in the database functions apply. The service key only signs
  confirmation codes.
- A write first returns a preview and a code that is valid for 30 minutes, for
  the same person and exactly the same details. If a balance or rate changed in
  the meantime, a new preview is returned.
- Claude is instructed to wait for the person's yes between the two calls. The
  server cannot verify that a person said yes, so keep Claude's own approval
  prompt on for the tools that save.
- `claude_entries` records every entry. Admins see all of them, Managers their own.
- No tool deletes, voids, refunds or manages staff or settings.

Tools live in `supabase/functions/_shared/claude-tools.ts`; tests in
`supabase/tests/claudeTools.test.mjs` (`pnpm test:db:claude`).
