# KITOMANGA LOGISTICS Management System — notes for coding agents

React 19 + Vite 8 + Tailwind CSS 4 single-page app on Supabase (Postgres, Auth,
Storage, Edge Functions). See README.md for setup.

## Rules

- Brand values live in `src/config/brand.ts` (fallbacks) and `company_settings`
  (runtime). Colours are CSS variables in `src/index.css` (`--kml-*`, and the
  `navy-*` / `cargo-*` Tailwind scales). Do not hardcode brand colours or
  company details in components.
- Never invent company addresses, phone numbers, emails, rates or registration
  numbers. Leave settings blank until the owner supplies verified values.
- Document numbers (KML-SHP, KML-INV, KML-RCP, KML-PL, KML-CUS) are allocated by
  the database. Never generate them in the browser.
- Only the publishable key may appear in browser code. The service-role key is
  used only inside `supabase/functions/*`.
- Every new migration must end by inserting its row into
  `supabase_migrations.schema_migrations` (see existing migrations).
- Use double quotes for strings containing apostrophes; export components as
  default exports.
- The UI is written in English and shown in Kiswahili through
  `src/i18n/sw.ts` (exact English text -> Kiswahili, plus `{}` patterns). When
  you add or change on-screen text, add its Kiswahili there. Mark customer
  data that must never be translated with `translate="no"`.

## Checks

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm test:db && pnpm build
pnpm e2e   # browser checks against an in-memory PostgreSQL emulation
```
