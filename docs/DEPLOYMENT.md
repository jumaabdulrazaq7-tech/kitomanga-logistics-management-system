# Deployment

## 1. Backend (Supabase)

```bash
npm i -g supabase            # or use npx supabase
supabase login
supabase link --project-ref <kitomanga-project-ref>
supabase db push             # all migrations in supabase/migrations
supabase functions deploy staff-login staff-admin complete-password-change agent-api
supabase secrets set APP_URL=https://app.<domain> ALLOWED_ORIGIN=https://app.<domain>
```

Supabase dashboard:
- Authentication → URL Configuration: Site URL = app URL; add it to Redirect URLs.
- Authentication → SMTP: configure a sender for password-reset emails.
- Authentication → Providers → Email: disable public sign-ups (staff accounts
  are created by administrators only).
- Database → Backups: confirm daily backups / PITR for production.

Create the first administrator (README). Then sign in and complete Company
Settings, shipping rates and today's exchange rates.

## 2. Frontend

### Netlify (config included)
1. New site from the repository (or drag-and-drop `dist/`).
2. Build command `pnpm build`, publish directory `dist`.
3. Environment: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
4. `netlify.toml` provides the SPA redirect and security headers.

### Vercel / Cloudflare Pages
Framework "Vite", build `pnpm build`, output `dist`, same two environment
variables, and an SPA fallback to `/index.html`.

### Own Linux server (Nginx)
```bash
pnpm install --frozen-lockfile
VITE_SUPABASE_URL=... VITE_SUPABASE_PUBLISHABLE_KEY=... pnpm build
sudo rsync -a --delete dist/ /var/www/kitomanga/
```
```nginx
server {
  listen 443 ssl http2;
  server_name app.<domain>;
  root /var/www/kitomanga;
  add_header X-Frame-Options DENY always;
  add_header X-Content-Type-Options nosniff always;
  add_header Referrer-Policy strict-origin-when-cross-origin always;
  location / { try_files $uri /index.html; }
  location /assets/ { expires 1y; add_header Cache-Control "public, immutable"; }
}
```
Use certbot for TLS.

## 3. Release checklist

- [ ] `pnpm check` passes (typecheck, lint, unit, database tests, build)
- [ ] `pnpm e2e` passes on a machine with Playwright
- [ ] Migrations applied to staging first; `supabase/tests/drift-check.sql` shows no MISSING rows
- [ ] Company Settings filled with verified information only
- [ ] Shipping and exchange rates configured
- [ ] Test shipment, payment, receipt, label and packing list printed on the real printers
- [ ] No previous-system URLs, keys or data anywhere (`grep -ri tcast` returns nothing)
