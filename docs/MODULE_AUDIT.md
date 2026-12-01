# Module audit (original system → KITOMANGA)

Audit of the original source before changes. "Kept" means the workflow was
preserved and rebranded; nothing was rebuilt from scratch.

## Architecture

- Frontend: React 19 SPA (Vite 8, Tailwind 4, Zustand stores, jsPDF,
  qrcode.react, qr-scanner, jsbarcode). Screen routing via state in `App.tsx`.
- Backend: Supabase. 24 original SQL migrations (plus one new KITOMANGA migration) define tables, RLS, triggers and
  `SECURITY DEFINER` RPCs (`create_shipment`, `record_payment`,
  `refund_payment`, `record_expense`, `correct_shipment_invoice`,
  `close_packing_list`, accounting posting, agent approvals…).
- Edge Functions (Deno): `staff-login` (username/email login), `staff-admin`
  (create/reset/disable staff with service role), `complete-password-change`,
  `agent-api` (n8n integration with approval queue).
- Auth: Supabase Auth; `staff_profiles` with roles Admin / Manager /
  Operations Staff, active flag, forced password change, custom permissions.

## Requested modules

| Module | Status |
|--------|--------|
| Dashboard & analytics | Kept |
| Customer management | Kept; added server-assigned `KML-CUS` numbers |
| Cargo registration | Kept (Create Shipment, multi-item cargo) |
| Goods Received Notes | **Not in original.** Receiving is the "Received at Dubai Office" status + item QR. Future: dedicated GRN document (`KML-GRN` prefix reserved) |
| Air cargo / Sea cargo | Kept (KG / CBM pricing) |
| Shipment management | Kept (statuses, holds, void, delete with audit, corrections) |
| Cargo tracking | Kept (`track_shipment()` public RPC, internal preview) |
| Warehouse management | Kept (Storage, Scan Item, item QR identities) |
| Packing lists | Kept; numbers now server-assigned `KML-PL` |
| Shipping labels & QR codes | Kept and rebranded |
| Invoice management | Kept; `KML-INV` numbers, corrections with revisions |
| Payments & receipts | Kept; `KML-RCP` numbers; receipts now A4 |
| Accounting & finance | Kept (double-entry, reports) |
| Expenses | Kept |
| Outstanding balances | Kept (payment status, balances) |
| Sourcing services | **Not in original** → future enhancement |
| CBM & weight calculators | Kept (CBM calculator in Create Shipment) |
| Shipping rate management | Kept (dated, audited) |
| Staff management | Kept |
| Roles & permissions | Kept (see OWNER_CONFIRMATION.md for requested extra roles) |
| Notifications | **Not in original** (only toasts). Preferences added to settings; sending is a future enhancement |
| Reports | Kept (Financial Reports) |
| Company settings | Extended (see CHANGELOG) |
| Audit logs | Kept in database (business, staff, rate audits); added settings audit. No audit-log viewer screen yet → future |
| Agents & approvals (n8n) | Kept |

## Issues found in the original and how they were handled

| # | Finding | Severity | Resolution |
|---|---------|----------|------------|
| 1 | 21 `company_settings` columns used by the UI (logo, offices, footers, prefixes, colours…) did not exist in any migration; saving settings on a fresh database fails | High | Added in `20261201090000` migration |
| 2 | No `company_settings` row was created; the app updates `id='default'` and would fail | High | Default row inserted |
| 3 | Packing-list numbers generated in the browser (race condition, duplicates under concurrent use) | Medium | Server-side trigger with locked counter |
| 4 | Receipt prefix hardcoded `RCT-`, not configurable | Low | Configurable `KML-RCP` via counter |
| 5 | Company settings writable by Managers in the database although the UI restricts editing to Admins | Medium | RLS restricted to Admins; changes audited |
| 6 | Edge Function CORS `Access-Control-Allow-Origin: *` | Low | Configurable `ALLOWED_ORIGIN` |
| 7 | Password reset redirected to the previous company's domain | High | `APP_URL` secret |
| 8 | Documents drawer built invoice numbers as `INV-<tracking>` instead of the stored number | Low | Uses stored invoice number |
| 9 | Most company details (bank, offices, footers, TIN) had no settings UI and footers/terms were not printed on invoices | Medium | Settings tabs added; footers, payment info and signatures printed |
| 10 | Role mismatch: frontend has "Accountant" and "Staff", database allows Admin/Manager/Operations Staff only | Medium | Documented; owner decision needed |
| 11 | "Remember me" checkbox on login is not wired (session is always persisted) | Low | Documented, unchanged |
| 12 | Item stickers ignored a custom logo from settings | Low | Fixed |
| 13 | Previous production project URL and admin emails present in docs | High (data isolation) | Removed |
| 14 | Unused demo data file with fictitious customers | Low | Removed |
| 15 | 10 lint warnings (unused variables/expressions) | Low | 4 fixed, remainder pre-existing and harmless |
