# KITOMANGA LOGISTICS Management System

Internal operations platform for **KITOMANGA LOGISTICS**: cargo registration,
air and sea shipments, warehouse storage and item QR codes, packing lists,
shipping labels, invoices, payments and receipts, double-entry accounting,
expenses, financial reports, staff roles and company settings.

Built with React 19, Vite 8, Tailwind CSS 4 and Supabase (PostgreSQL, Auth,
Storage, Edge Functions). This is a **private, staff-only** application.

> This project was derived from an earlier cargo system and is now fully
> independent: it has its own Supabase project, its own credentials and no
> data from the previous system. See `CHANGELOG.md`.

## Contents

- [Modules](#modules)
- [Project structure](#project-structure)
- [Local installation (Linux)](#local-installation-linux)
- [Database setup](#database-setup)
- [Creating the first administrator](#creating-the-first-administrator)
- [Deployment](#deployment)
- [Document numbering](#document-numbering)
- [Branding and theme](#branding-and-theme)
- [Testing](#testing)
- Further docs: `docs/DEPLOYMENT.md`, `docs/EXTERNAL_CREDENTIALS.md`,
  `docs/OWNER_CONFIRMATION.md`, `docs/TESTING_REPORT.md`, `docs/MODULE_AUDIT.md`,
  `supabase/README.md`

## Modules

| Module | Screen | Notes |
| --- | --- | --- |
| Dashboard & analytics | Dashboard | Operational overview by status |
| Customers | Customers | Server-assigned customer numbers `KML-CUS-0001` |
| Cargo registration / shipments | Create Shipment, Shipments, Shipment Details | Air and sea cargo, multi-item cargo, status lifecycle, holds |
| Cargo tracking | Public Portal (preview), `track_shipment()` RPC | Public website can call `track_shipment()` only |
| Warehouse | Storage, Scan Item | Item QR identities, storage inventory |
| Packing lists | Packing Lists | Boxes, partial dispatch, close list |
| Shipping labels & QR codes | Shipment Details, Item stickers | 152×101 mm label; 50×30 / 60×40 / 100×50 mm stickers |
| Invoices | Shipment Details, Documents | Immutable invoice numbers, corrections with revision history |
| Payments & receipts | Payments, Shipment Details | Atomic, idempotent `record_payment()`; refunds |
| Accounting & finance | Financial Reports | Double-entry journal, other income, voids |
| Operations reports | Operations Reports | Cargo moved per day/week/month, customers, destinations, transit time; PDF and CSV |
| Expenses | Expenses | Idempotent `record_expense()` |
| Outstanding balances | Payments, Reports | Paid / Partially Paid / Unpaid |
| CBM & weight calculator | Create Shipment | CBM from dimensions |
| Shipping rates & exchange rates | Company Settings | Dated history, audited |
| Staff & roles | Staff Management | Admin, Manager, Operations Staff; custom permissions |
| Company settings | Company Settings | Identity, offices, branches, logo, colours, prefixes, footers, payment methods |
| Audit logs | Database | Business audit log, staff audit, rate audit, settings audit |
| Agents & approvals | Agents & Approvals | n8n API connections with human approval |

Not present in the original system and therefore **not implemented** (listed as
future enhancements in `docs/MODULE_AUDIT.md`): Goods Received Notes (a
`KML-GRN` prefix is reserved), sourcing services, customer self-service login,
outbound notifications (SMS/WhatsApp/email), and the Warehouse Staff / Customer
Service / Accountant / Customer roles at database level.

## Project structure

```
src/
  App.tsx                 shell: sidebar, top bar, routing, permissions
  config/brand.ts         brand fallbacks + default document prefixes
  index.css               theme tokens (--kml-*, navy-*/cargo-* scales)
  lib/theme.ts            applies Company Settings colours at runtime
  lib/pdf.ts              invoices, receipts, labels, packing lists (jsPDF)
  lib/itemStickers.tsx    printable item QR stickers
  lib/permissions.ts      role -> permission matrix (mirrors the database)
  screens/                one file per screen
  store/                  Zustand stores (Supabase reads/writes)
  imports/                bundled KITOMANGA logo + mark
public/                   PWA manifest, icons, service worker, brand assets
supabase/
  migrations/             full schema, RLS, RPCs (apply in filename order)
  functions/              Edge Functions: staff-login, staff-admin,
                          complete-password-change, agent-api
  tests/                  PGlite-based database tests and SQL QA scripts
scripts/e2e/              browser checks against an in-memory database
docs/                     deployment, credentials, audit, testing report
```

## Local installation (Linux)

Requirements: Node.js 22, pnpm 10 (`corepack enable` provides pnpm), git.
For database work you also need the [Supabase CLI](https://supabase.com/docs/guides/cli)
and, for a local Supabase stack, Docker.

```bash
# 1. Install
corepack enable
pnpm install

# 2. Configure the browser environment
cp .env.example .env.local
# edit .env.local: VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from
# YOUR KITOMANGA Supabase project (Project Settings -> API)

# 3. Run
pnpm dev            # http://localhost:5173
pnpm build          # production build in dist/
pnpm preview        # serve the production build
```

Without `.env.local` the app starts and shows the login page but cannot sign in.

## Database setup

Create a **new** Supabase project for KITOMANGA LOGISTICS. Do not point this app
at any other company's project.

```bash
supabase login
supabase link --project-ref <your-kitomanga-project-ref>
supabase db push                       # applies supabase/migrations in order
supabase functions deploy staff-login staff-admin complete-password-change agent-api
supabase secrets set APP_URL=https://<your-app-domain> ALLOWED_ORIGIN=https://<your-app-domain>
```

Alternatively paste each file in `supabase/migrations/` into the SQL editor in
filename order. The last migration,
`20261201090000_kml_document_numbering_and_settings.sql`, creates the single
`company_settings` row with KITOMANGA defaults (contact details left blank).

Local stack (optional): `supabase start` then `supabase db reset` applies all
migrations to a local Docker Postgres. Use synthetic data only.

More detail, including rollback-only QA scripts: `supabase/README.md`.

## Creating the first administrator

1. Supabase dashboard -> Authentication -> Users -> **Add user** (email +
   password, auto-confirm). A `staff_profiles` row is created automatically
   with role `Operations Staff` and a generated username.
2. SQL editor:
   ```sql
   update public.staff_profiles
   set role = 'Admin', must_change_password = false
   where email = 'owner@your-domain';
   ```
3. Sign in, open **Company Settings** and enter the verified company details,
   logo, bank details, payment methods and footers.
4. Create other staff from **Staff Management** (uses the `staff-admin` Edge
   Function, which holds the service-role key server-side).

## Deployment

The app is a static SPA (`pnpm build` -> `dist/`). `netlify.toml` is included
(SPA redirect + security headers). Any static host works (Netlify, Vercel,
Cloudflare Pages, Nginx). Set `VITE_SUPABASE_URL` and
`VITE_SUPABASE_PUBLISHABLE_KEY` in the host's build environment. Full steps,
including Nginx and Supabase Auth URL configuration: `docs/DEPLOYMENT.md`.

## Document numbering

Allocated by the database (race-safe counters with row locks), never by the
browser. Prefixes are editable in **Company Settings -> Documents & Numbering**.

| Document | Default format | Notes |
| --- | --- | --- |
| Shipment / tracking | `KML-SHP-YYYYMMDD-0001` | per-day counter |
| Invoice | `KML-INV-YYYYMMDD-0001` | same suffix as its shipment; immutable |
| Receipt | `KML-RCP-YYYYMMDD-0001` | per-day counter |
| Packing list | `KML-PL-YYYYMMDD-0001` | assigned by trigger; immutable |
| Goods Received Note | `KML-GRN-YYYYMMDD-0001` | reserved for a future GRN module |
| Customer | `KML-CUS-0001` | running number; assigned by trigger; immutable |

The date part uses the time zone in settings (default `Asia/Dubai`, kept from
the original system; confirm with the owner).

## Branding and theme

- Logo: `src/imports/kitomanga-logo.png` (bundled default),
  `public/brand/` (full-resolution transparent PNG and mark), PWA icons in
  `public/`. Administrators can upload a replacement logo in settings.
- Colours (sampled from the official logo and website):
  primary blue `#023A99`, secondary red `#D90714`, navy `#022B6F`,
  text `#10243D`, background `#F4F7FB`.
- All colours are tokens in `src/index.css`; Company Settings colours override
  them at runtime (`src/lib/theme.ts`) and are used on printed documents.

## Testing

```bash
pnpm typecheck        # TypeScript
pnpm lint             # oxlint
pnpm test             # domain unit tests (node:test)
pnpm test:db          # all migrations + numbering + invoice-correction tests on in-memory PostgreSQL
pnpm build            # production build
pnpm e2e              # Chromium browser checks against the in-memory database
pnpm check            # everything except e2e
```

`pnpm e2e` needs Playwright with Chromium available on the machine
(`npm i -g playwright && npx playwright install chromium`). Results and
screenshots go to `test-results/e2e/`. See `docs/TESTING_REPORT.md`.
