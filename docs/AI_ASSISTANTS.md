# ChatGPT and Claude connector

Lets an Admin or Manager work in the live app by telling ChatGPT or Claude what to do.
Each person chooses which one to connect; both use the same address:
`<SUPABASE_URL>/functions/v1/ai-assistant`.

## Switch it on (once)

1. Deploy the app (runs migration `20261229200000_assistant_entries.sql`).
2. Deploy the function: `supabase functions deploy ai-assistant` (gateway JWT check
   off, see `supabase/config.toml`; the function checks the token itself).
3. Supabase dashboard, Authentication > URL Configuration: Site URL must be the
   app's address, `https://app.kitomangalogistics.com`.
4. Supabase dashboard, Authentication > OAuth Server: enable it, set the
   authorization path to `/oauth/consent`, and allow dynamic client registration.
   Dynamic registration lets any program *ask*; the consent page only lets
   ChatGPT (`chatgpt.com` connector callbacks) and Claude
   (`claude.ai`, `claude.com`) receive a sign-in, and only for Admins and Managers.

## Connect (each person)

App > Administration > Work with AI shows the address and the steps.
ChatGPT custom servers are web only. OpenAI's help center lists changes (not only
reading) for Business and Enterprise/Edu, and reading only for Pro:
<https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt>.
Its developer pages do not name plans, so test a save before relying on another plan.

ChatGPT also asks for the `openid` scope, which needs an asymmetric JWT signing
key in Supabase (this project uses ES256; do not go back to HS256).

Disconnect on the same screen; disabling a staff account also stops it.

## How it is kept safe

- Calls run with the person's own access token, so Row Level Security and the
  role checks in the database functions apply. The service key only signs
  confirmation codes.
- A write first returns a preview and a code that is valid for 30 minutes, for
  the same person and exactly the same details. If a balance or rate changed in
  the meantime, a new preview is returned.
- The assistant is instructed to wait for the person's yes between the two calls. The
  server cannot verify that a person said yes, so keep its own approval
  prompt on for the tools that save.
- `assistant_entries` records every entry. Admins see all of them, Managers their own.
- No tool deletes, voids, refunds or manages staff or settings.

Tools live in `supabase/functions/_shared/assistant-tools.ts`; tests in
`supabase/tests/assistantTools.test.mjs` (`pnpm test:db:assistant`).
