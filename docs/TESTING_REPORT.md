# Testing report — KITOMANGA LOGISTICS Management System 1.0.0

Date: 2026-12-01. All results below were produced by actually running the
commands in a Linux container (Node.js 22, pnpm 10, Chromium via Playwright).
No live Supabase project, real customer data or TCAST credentials were used;
all data is synthetic.

## Summary

| Check | Command | Result |
| --- | --- | --- |
| TypeScript | `pnpm typecheck` | Pass, 0 errors |
| Lint | `pnpm lint` (oxlint) | 0 errors; ~10 warnings, all present in the original code (unused variables, two `no-unused-expressions` in `ShipmentDetail.tsx`) |
| Unit tests | `pnpm test` | 68 / 68 pass |
| Migrations | `pnpm test:db` | All migrations apply in order on in-memory PostgreSQL (PGlite) and re-apply cleanly |
| Document numbering | `pnpm test:db` | 13 / 13 pass (`supabase/tests/documentNumbering.test.mjs`) |
| Invoice corrections | `pnpm test:db` | 15 / 15 pass |
| Production build | `pnpm build` | Pass |
| Browser checks | `pnpm e2e` | 17 / 17 pass, 0 unexpected console errors |

Baseline before any change (original code): typecheck, 67 unit tests, build
and DB tests all passed, so nothing was broken to begin with.

## Document numbering checks (database)

Covered by the 13 PostgreSQL checks: default prefixes; `KML-SHP-YYYYMMDD-0001`
format and per-day counter; invoice shares the shipment suffix
(`KML-INV-…`); receipts `KML-RCP-…` from `record_payment()`; packing-list
numbers assigned by trigger and immutable; customer numbers `KML-CUS-0001`
assigned by trigger, backfilled for existing rows and immutable; GRN prefix
reserved; custom prefixes from settings honoured; invalid prefixes rejected by
CHECK constraints; numbers never reused after a counter bump; settings audit
row written; only Admin may update company settings.

## Browser checks (`pnpm e2e`)

The real built UI runs in Chromium against a local emulation of the Supabase
REST/Auth API backed by all migrations in in-memory PostgreSQL.

1. Login page shows KITOMANGA branding and no TCAST text
2. Wrong password is rejected with a clear message
3. Staff can sign in and reach the dashboard
4. Shipments list shows server-assigned KML-SHP numbers
5. Shipment detail opens with items and payment
6. Customers list shows KML-CUS numbers
7. New customer can be registered and gets the next KML-CUS number
8. Payments page lists KML-RCP receipts
9. Packing list can be created with a KML-PL number
10. Company settings save to the real schema (all tabs)
11. Invoice, shipping label and shipment receipt PDFs download
12. Payment receipt PDF downloads from Payments
13. Collapsed sidebar shows the logo mark
14. Tablet layout has no horizontal overflow
15. Mobile layout has no horizontal overflow
16. Mobile navigation drawer opens
17. Login page fits a phone screen

Screenshots and the generated PDFs (invoice, receipts, shipping label) were
saved to `test-results/e2e/` and reviewed by eye: logo, colours, KML numbers,
contact lines, payment block and signature lines render correctly.

## Not tested (needs the owner's real environment)

- A hosted Supabase project (migrations were applied only to in-memory
  PostgreSQL; `supabase db push` against a real project still has to be run).
- Edge Functions in the Deno runtime (`staff-login`, `staff-admin`,
  `complete-password-change`, `agent-api`) — code reviewed, not executed.
- Password-reset emails and Supabase Auth redirect URLs.
- Real printers and label printers (label size 152×101 mm and sticker sizes
  were kept from the original, but not printed).
- Camera QR scanning on a phone (Scan Item screen).
- n8n agent workflows against a live n8n instance.
- Performance under real data volumes and concurrent users on a real database
  (concurrency safety is by design: counters use row locks).

## Known warnings left as they were

Lint warnings that existed in the original code were not changed to avoid
behaviour changes; see `docs/MODULE_AUDIT.md` for the full findings list.
