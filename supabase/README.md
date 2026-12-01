# Supabase backend — KITOMANGA LOGISTICS

One dedicated Supabase project backs this app. The optional public website may
call only the read-only `track_shipment(text)` function with the publishable
key; every table is protected by Row Level Security and requires an active
staff session.

## Rule about production

Never apply a migration to production before it is merged and tested on a
staging project. Every migration ends by inserting its own row into
`supabase_migrations.schema_migrations`; `tests/drift-check.sql` (read-only)
shows which migrations a database actually has, and
`tests/drift-check-ledger.sql` compares that with the ledger.

## Apply the schema to a NEW project

```bash
supabase link --project-ref <kitomanga-project-ref>
supabase db push
```

or run every file in `migrations/` in filename order in the SQL editor.
`0001_shipments_and_auth.sql` creates the base tables; later files add item
QR codes, packing boxes, storage, accounting, status lifecycle, payments,
extra charges, corrections, agent approvals and server-side numbering.
`20261201090000_kml_document_numbering_and_settings.sql` adds the KITOMANGA
document counters (`KML-SHP/INV/RCP/PL/GRN/CUS`), the full company-settings
columns, the default settings row (no contact details), admin-only settings
writes and the settings audit table.

Storage: `staff-profile-images` (private, 2 MB, JPG/PNG/WEBP) is created by
migration in this project only. The company logo is stored in
`company_settings.logo_path` as a validated data URL (≤ 300 KB), so no public
bucket is needed.

## Edge Functions

| Function | Purpose | Secrets |
|----------|---------|---------|
| `staff-login` | Email or username login, password-reset request | `APP_URL` (reset redirect) |
| `staff-admin` | Admin: create staff, reset passwords, enable/disable | service role (automatic) |
| `complete-password-change` | Forced first-login password change | — |
| `agent-api` | n8n agent integration with human approval | — |

All functions honour `ALLOWED_ORIGIN` for CORS.

```bash
supabase functions deploy staff-login staff-admin complete-password-change agent-api
supabase secrets set APP_URL=https://app.<domain> ALLOWED_ORIGIN=https://app.<domain>
```

## Tests (no hosted database needed)

```bash
pnpm test:db             # applies every migration to in-memory PostgreSQL (PGlite), then:
                         #  - documentNumbering.test.mjs (numbering, settings, access rules)
                         #  - shipmentInvoiceCorrections.test.mjs
```

The `tests/*_qa.sql` files are rollback-only QA scripts for a scratch database
(never production): they create synthetic fixtures inside a transaction and
roll back.

## First administrator

Create a user in Authentication → Users, then:

```sql
update public.staff_profiles set role = 'Admin', must_change_password = false
where email = '<owner email>';
```

New users default to `Operations Staff`. Roles: Admin, Manager, Operations Staff.
