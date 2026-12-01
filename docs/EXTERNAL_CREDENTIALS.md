# External accounts and credentials

KITOMANGA LOGISTICS must use **its own** accounts. Nothing from the previous
system (project URLs, keys, passwords, n8n credentials, domains) is reused, and
no such values are stored in this repository.

| # | Service | Needed for | Where the value goes | Required? |
|---|---------|-----------|----------------------|-----------|
| 1 | **Supabase project** (new, owned by KITOMANGA) | Database, Auth, Storage, Edge Functions | — | Yes |
| 2 | Supabase **Project URL** | Browser app | `VITE_SUPABASE_URL` (host build env / `.env.local`) | Yes |
| 3 | Supabase **publishable (anon) key** | Browser app | `VITE_SUPABASE_PUBLISHABLE_KEY` | Yes |
| 4 | Supabase **service-role / secret key** | Edge Functions only (`staff-admin`, `staff-login`, `agent-api`) | Injected automatically by Supabase as `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEYS`. **Never** in `.env.local`, `VITE_*`, git or the frontend | Yes (automatic) |
| 5 | `APP_URL` Edge Function secret | Password-reset redirect | `supabase secrets set APP_URL=https://app.<domain>` | Recommended |
| 6 | `ALLOWED_ORIGIN` Edge Function secret | Restrict CORS to the deployed app | `supabase secrets set ALLOWED_ORIGIN=https://app.<domain>` | Recommended |
| 7 | Static hosting account (Netlify, Vercel, Cloudflare Pages or own server) | Serving `dist/` | Host dashboard | Yes |
| 8 | Domain / DNS (e.g. `app.kitomangalogistics.com`) | App URL, TLS | DNS provider | Recommended |
| 9 | SMTP provider (e.g. Resend, SendGrid, Mailgun) | Reliable password-reset emails from Supabase Auth | Supabase → Authentication → SMTP | Recommended for production |
| 10 | Supabase CLI access token | Running `supabase link / db push / functions deploy` | Developer machine (`supabase login`) | For deployment |
| 11 | n8n (optional) | Agent integrations in `docs/n8n/` | n8n credentials (header auth with a token created in **Agents & Approvals**) | Optional |
| 12 | SMS / WhatsApp / email notification provider | Customer notifications (not implemented yet) | Future | Optional / future |

## Setup procedure (summary)

1. Create the Supabase project (region close to users, e.g. Europe or
   Middle East). Save the database password in a password manager.
2. Project Settings → API: copy Project URL and publishable key into the
   hosting provider's environment variables.
3. Authentication → URL Configuration: set Site URL to the app URL and add it
   to Redirect URLs.
4. `supabase link`, `supabase db push`, `supabase functions deploy …`,
   `supabase secrets set APP_URL=… ALLOWED_ORIGIN=…`.
5. Configure SMTP for Auth emails.
6. Create the first administrator (README → "Creating the first administrator").

Rotate any key immediately if it is ever pasted into chat, email, a ticket or
committed to git.
