# Changelog

## Unreleased

### ChatGPT and Claude can do everything except delete or void shipments
- Correct a saved shipment or invoice (kg, CBM, rate, items, discount, currency,
  date), change or remove an extra charge, refund a payment (Admin), cancel an
  expense or account entry, and combine a customer's invoices.
- Payments in another currency than the invoice, and more than is owed: the rest
  is kept as an advance (new account 2050 Customer Advances; exchange differences
  go to 4095) and used on later invoices. Customer Profile shows the advance with
  a "Use advance" button; ledger, statement, receipts and Payments show it.
- One confirmation can cover up to 25 entries, saved all or none.
- A photo or PDF can be attached while recording a payment (ChatGPT directly,
  Claude through a link to the new `/?attach=` page).
- Secure links to invoices, receipts, GRNs, combined invoices and statements,
  with WhatsApp and email messages ready, and every report as tables in the chat.
- Migration 20261230180000; redeploy `ai-assistant` and `shared-document`.

### Work in the app by telling ChatGPT or Claude what to do
- New Edge Function `ai-assistant`: a remote MCP server that an Admin or Manager
  adds in ChatGPT or Claude, whichever they choose, and signs in to with their
  own account. The assistant can look up customers, shipments, balances and entries, and save
  customers, shipments, invoice charges, payments, expenses, Dr / Cr entries,
  status changes and exchange rates. It cannot delete, void or refund.
- Nothing is saved on the first call: it returns a preview and a code signed for
  those exact details. `save_through_assistant()` (migration 20261229200000) saves
  and logs the entry in one transaction, and a repeated code never saves twice.
- New Administration > Work with AI screen (address to connect, connected
  accounts, entries made through AI) and the `/oauth/consent` page.
- Setup: docs/AI_ASSISTANTS.md.

### Accounts as a list or a T account, with direct Dr / Cr entries
- New Finance > Accounts (Dr / Cr) screen with every customer and, for Admins
  and Managers, the company's own accounts (Cash, Bank, expenses, capital...).
  Each opens as a list or as a T account; the choice is remembered. The Ledger
  tab on Customer Profile has the same choice.
- Customer account: type a payment on the Cr side (oldest invoices first, with
  receipts, Cash or Bank debited) or a charge on the Dr side (added to the
  chosen invoice).
- Company accounts: type on either side and choose the other account;
  `post_account_entry()` (migration 20261228210000) posts both sides. An
  expense paid from Cash or Bank also shows on the Expenses screen. Customer
  balances and cargo revenue take no direct entries, so they always agree with
  the invoices.
- The books are now read page by page, so more than 1,000 journal lines no
  longer leave figures out.

### Other charges on an invoice
- Shipment Detail has an "Add Charges to Invoice" button: add one or several
  charges at once (own name such as Transport, or a standard type), see the new
  invoice total, and save. Each charge is its own line on the invoice PDF.
- Create Shipment can add the same charges in the Currency step. The shipment,
  invoice and charges are saved together or not at all, and drafts keep them.
- A charge may be entered in USD, TZS or AED; it is converted to the invoice
  currency at that invoice's exchange rate and the typed amount is kept as a note.
- In "Add Cargo Extra Charge", the type "Other" now starts as billable to the
  customer. Before, it started as a company expense and never reached the invoice.
- Migration `20261224210000_invoice_charges.sql`.

### Customer ledger and consolidated statement
- Each customer profile has a Ledger tab: every invoice, billable extra charge
  and payment in date order with a running balance, for any period, with one
  ledger per currency. It ends at the same amount owed as the profile.
- Consolidated statement: one PDF for the chosen period with the opening
  balance, everything billed and paid, the closing balance, the invoices still
  unpaid on the last day and how long they have been unpaid. It can be sent by
  WhatsApp or email like other documents, and the ledger downloads as CSV.
- Customer Statement (Financial Reports) now shows the same ledger, with
  opening and closing balances, and lists every customer when none is chosen.
  Voided shipments no longer appear in it, and the payment method filter no
  longer changes its balance.

### Reports as PDF and new Operations Reports
- Every financial report has a Download PDF button that makes a branded A4 PDF
  (landscape for wide tables) with the period, currency and filters used.
  Print is still available. PDFs stay in English, like the other documents.
- The Excel (CSV) download now contains every table of a report. Before, it
  held only the first one, and Income Statement, Balance Sheet, Cash Flow and
  Revenue AIR / SEA could not be downloaded.
- Customer Statement (Financial Reports) applies the date filter to invoices
  as well as payments, and unpaid-balance reports say "As of" today because
  the date filter does not change them.
- New Operations Reports screen (Cargo Operations menu, for staff who may view
  reports): Cargo Moved per day, week or month (kg, shipments, CBM), Cargo by
  Customer, Cargo by Destination, Transit Time, Cargo Not Delivered, Shipment
  Register and Shipments Without Kg, with date and air/sea filters.
- Shipments with no kg recorded (usually charged per piece) are counted and
  listed, because they make kg totals lower than the real weight.

### Choose the order of shipments
- The Shipments screen can be sorted newest first (default), oldest first, or
  by customer A–Z / Z–A. The order follows the shipment date, applies across
  all pages and to the Excel (CSV) download, and is remembered on each device.

### Choose which shipments to view
- The Shipments screen has quick views: All, In progress, Not fully paid,
  Paid, Arrived and On Hold, each with its count. They work together with the
  existing status, method, customer, date and search filters, and the Excel
  (CSV) download contains the chosen view. Voided shipments appear only under
  All.

### Kiswahili and English
- An SW / EN switch (top bar, side menu on phones, login page and public
  tracking page) shows the whole app in Kiswahili or English. The choice is
  remembered on each device; English stays the default.
- Menus, buttons, forms, tables, messages, statuses and error texts are
  translated from `src/i18n/sw.ts`. Customer data is shown as entered.
  Printed documents (invoice, receipt, label, packing list, statement) and
  messages sent to customers stay in English.

### Combined invoice shows the cargo, kg and rate of each shipment
- Each shipment on a combined invoice now lists its cargo description, mode
  and route, every cargo item with its quantity (and price per piece where
  charged per piece), and its kg, CBM, pieces and billed rate, as the single
  invoice does. The TOTAL row adds up kg, CBM and pieces.

### Earlier shipment dates and editable shipment dates
- Create Shipment (Review step) has a Shipment Date field. It defaults to
  today; staff can choose an earlier date for cargo received before today
  (never a future date). The date is used on the invoice, statement, aging and
  lists. Shipment and invoice numbers are still allocated by the database with
  today's date, and the timeline notes the day it was entered.
- Edit Shipment has a Shipment date field. Changing only the date does not
  issue a revised invoice; the change, who made it and the reason appear in
  Change History ("Shipment date changed") and the Activity Log.
- Migration 20261218100000 adds valid_shipment_date() and
  change_shipment_date(), and lets create_shipment take shipmentDate.

### Combine a customer's unpaid invoices into one invoice
- Customer Profile has a **Combine invoices** button. It lists the customer's
  unpaid shipment invoices in one currency (all ticked; untick any to leave
  out), takes an invoice date, optional due date and note, and issues one
  invoice for the whole debt, numbered by the database as
  `<invoice prefix>-C-YYYYMMDD-0001` (e.g. KML-INV-C-20261218-0001).
- The PDF lists each shipment and its invoice number with invoiced, paid and
  balance, the total amount due and the payment information. It can be
  viewed, downloaded and sent by WhatsApp or email like any other document.
- A new **Combined Invoices** tab shows each one with what is still owed
  today, and lets staff **Pay** it (the money is spread over its shipments,
  oldest first, one receipt each) or **Cancel** it with a reason.
- Shipment invoices stay the accounting records: combining adds no journal
  entries. A newer combined invoice covering the same shipments marks the
  older one REPLACED.
- Migration 20261218090000 (table combined_invoices, RPCs
  create_combined_invoice, record_combined_invoice_payment,
  cancel_combined_invoice); `pnpm test:db:combined-invoices`.

### Documents restyled to match the Horse Cargo layout
- Invoice, payment receipt, goods received note, packing list, customer
  statement and the 152 x 101 mm shipping label now share one layout taken
  from the Horse Cargo app's documents: logo and company details on the left,
  title and document number on the right, a brand-colour rule, the customer
  and shipment facts beside a "Scan to verify document" QR box, brand-colour
  section headings, light-grey table headers with bold TOTAL / BALANCE DUE
  rows, a PAID / PARTIAL / UNPAID stamp, a boxed Payment Information panel
  (only from Company Settings), signature lines and "Company / Page x of y"
  on every page. KITOMANGA colours and verified settings are kept; no Horse
  Cargo details are copied. The roll (thermal) label is unchanged.
- The shipment receipt is now titled "Goods Received Note", as it is named
  when shared. Browser checks now also download the packing list PDF.

### Brought over from the TWIGA app (2026-12-14 changes)
- **Every staff member can update status and edit shipments.** Skipping or
  going back a stage, and every edit, still needs a reason. An Admin can take
  Edit Shipment away from one person by removing "Edit shipments" from their
  custom permissions. Migration `20261216180000_all_staff_edit_shipments.sql`
  lifts the role checks in `transition_shipment_status` and
  `correct_shipment_invoice`, lets staff read `shipment_invoice_corrections`,
  and lets the edit RPC (only) replace the invoice journal for staff.
- **Change History** panel on Shipment Detail: who changed the status, put it
  on hold, cancelled or edited the shipment, when, the reason, and each
  field's old and new value.
- **Login History** under Staff Management (Admins only): login time, logout
  time, duration and device for every staff member. Migration
  `20261216181000_staff_login_logout_history.sql` adds `staff_login_events`
  and `record_staff_session_event()`. Closing the app without pressing Log out
  records no logout time.
- **Customer Reviews** screen. Migration `20261216182000_customer_reviews.sql`
  adds `customer_reviews`, `submit_customer_review` (website, always pending,
  spam limits), `get_public_reviews` (approved only, safe fields) and
  `moderate_customer_review` (Admin/Manager). The website form that calls
  `submit_customer_review` is a separate change on the website.
- Tests: `pnpm test:db:login-history`, `pnpm test:db:reviews`, new unit tests
  and three new e2e checks.

### Per-piece prices in USD, AED (Dirham) or TZS
- The price per piece now has a currency choice. It is converted to USD with
  the shipment's exchange rate; when it is in the invoice currency it is billed
  exactly as entered (e.g. 5 x TZS 50,000 = TZS 250,000 on a TZS invoice).
- Migration `20261209150000_per_item_price_currency.sql` adds
  `shipment_items.unit_price` and `price_currency` (existing per-piece prices
  become USD) and updates `create_shipment` / `correct_shipment_invoice`.
- `pnpm test:db:per-item-currency` and new unit tests cover it. The local
  PostgreSQL emulation now returns dates as `YYYY-MM-DD`, like the real API.

### Items charged per piece (e.g. phones)
- Each cargo item can be charged **By KG/CBM** (as before) or **Per piece**
  with a USD price per piece. The shipment total is weight/CBM x rate plus
  quantity x price for every per-piece item. A shipment of only per-piece
  items has no weight/CBM charge.
- Shown on Create Shipment (items, weight, price and review steps), Shipment
  Detail, the invoice PDF (Charged / Amount columns and a "Charged per piece
  USD" line) and the shipment receipt PDF. Edit Shipment can correct the price
  per piece with a reason, like any other invoice correction.
- Migration `20261209090000_per_item_pricing_and_storage_locations.sql` adds
  `shipment_items.charge_basis`, `unit_price_usd`, `line_amount_usd` and
  `shipments.per_item_amount_usd`; `create_shipment` checks the per-piece total
  on the server and `correct_shipment_invoice` recalculates it. Existing items
  are `MEASUREMENT` and existing totals do not change.

### Storage by location
- Storage now shows where each item is: **Dubai** (not yet dispatched),
  **In transit** (dispatched, not yet arrived) or **Dar es Salaam** (arrived,
  not yet collected), with a count per location and a filter.
- `search_inventory` gains `p_location` and per-location quantities;
  `inventory_location_summary()` gives the totals.
- `pnpm test:db:per-item`, new unit tests and two browser checks cover both.

### Shipment drafts (unfinished shipments)
- The Create Shipment form now saves itself as a draft while staff type. Leaving
  the page, closing the tab, losing the connection or signing out keeps
  everything entered; the draft resumes on the same step, on any device.
- New migration `20261202090000_shipment_drafts.sql` adds the
  `shipment_drafts` table (private to the staff member who started it, RLS)
  and the `save_shipment_draft` RPC. Drafts are not shipments: they get no
  KML-SHP/KML-INV number and never appear in shipment lists, tracking,
  invoices, payments or reports. A draft is deleted when its shipment is
  created, or when the person discards it.
- Unfinished drafts are listed on Shipments and Dashboard with Continue and
  Discard. Each change is also kept on the device immediately and uploaded
  when the connection allows.
- `pnpm test:db:drafts`, `src/lib/shipmentDraft.test.ts` and a new browser
  check cover saving, privacy, numbering and resuming.

### Website tracking
- New migration `20261201120000_website_public_tracking.sql` adds
  `get_public_shipment_tracking(lookup_tracking_number)` for the company
  website's `/tracking` page. It returns only tracking number, status, origin,
  destination, shipment method, received date, latest update and a milestone
  timeline. No customer, price, payment, invoice or internal-note data; voided
  shipments are hidden; anon still has no table access.
- `pnpm test:db:website-tracking` covers the projection and access rules.

## 1.0.0 — 2026-12-01 — KITOMANGA LOGISTICS Management System

First release as an independent KITOMANGA LOGISTICS platform, derived from an
existing cargo management codebase. All working modules and workflows were
preserved; nothing was rebuilt from scratch.

### Branding
- Company name **KITOMANGA LOGISTICS**, short name **KITOMANGA**, system prefix **KML**.
- Official logo added (transparent PNG generated from the supplied file; emblem
  mark; favicons; PWA icons 192/512/maskable; apple-touch icon).
- New login page: white logo plate on brand navy, verified website tagline and
  services, no decorative glows or route art.
- Sidebar: logo mark + name, collapsible; Modal, item details, staff
  credentials text, public tracking header, page title, manifest, service
  worker cache name all rebranded.
- Package renamed `kitomanga-logistics-management-system`; Supabase
  `project_id` `kitomanga-logistics`.
- All previous-brand references, domains, admin emails, production project
  URL and demo data removed.

### Theme
- Central tokens in `src/index.css`: `--kml-primary #023A99` (logo blue),
  `--kml-secondary #D90714` (logo red), `--kml-navy #022B6F` (website theme),
  `--kml-text #10243D`, `--kml-bg #F4F7FB`; Tailwind `navy-*` (brand blue) and
  `cargo-*` (brand red) scales redefined.
- Hardcoded colours in components replaced with tokens; gradients reduced to
  solid brand colours.
- Company Settings colours applied at runtime (`src/lib/theme.ts`) and on PDFs.

### Documents
- Invoice: brand header colours, verified contact lines (blank fields omitted),
  payment information block (bank, SWIFT, IBAN, instructions), invoice footer
  and terms, signature lines (authorised / customer).
- Receipt: now **A4** (was A5), brand header, receipt footer and terms,
  signature lines (cashier / customer).
- Shipping label (152×101 mm, unchanged size): navy band with logo on a white
  plate, red accent rule, blue service badge.
- Packing list: brand header, packing-list footer.
- Item stickers use the logo configured in settings.
- All documents keep one verification QR code.

### Document numbering (server-side, concurrency-safe)
- New migration `20261201090000_kml_document_numbering_and_settings.sql`.
- `KML-SHP-YYYYMMDD-0001`, `KML-INV-YYYYMMDD-0001` (same suffix as shipment),
  `KML-RCP-YYYYMMDD-0001`, `KML-PL-YYYYMMDD-0001`, `KML-CUS-0001`; `KML-GRN`
  reserved. Prefixes and date time zone configurable; validated by CHECK constraints.
- Packing-list and customer numbers assigned by triggers and immutable.
- Browser-side number generators removed.

### Company settings
- Schema now contains every column the app uses (21 were missing), plus
  invoice/receipt/GRN/customer prefixes, time zone, payment methods, branches
  and notification preferences; default row created.
- New tabs: **Branding** (logo upload ≤300 KB, colours), **Documents &
  Numbering** (prefixes with live preview, payment methods, bank details,
  footers); Company tab gains contacts, registration, Dubai/Tanzania offices,
  branches and notification preferences.
- Payment-method dropdowns read from settings.

### Security
- Company settings writes restricted to Admins in RLS (was Admin + Manager);
  all changes recorded in `company_settings_audit`.
- Edge Functions: CORS origin configurable via `ALLOWED_ORIGIN`; password-reset
  redirect via `APP_URL` instead of a hardcoded domain.
- `.env.example` documents that only the publishable key may be used in the browser.
- Netlify security headers; `robots.txt` and `noindex` for the internal app.

### Tooling and tests
- Figma Make build plugins removed from `vite.config.ts`.
- `oxlint` added (`pnpm lint`); `pnpm check` runs everything.
- New `supabase/tests/documentNumbering.test.mjs` (13 PostgreSQL checks)
  replaces the previous brand-specific numbering test.
- New `scripts/e2e` browser checks driving the real UI against all
  migrations in in-memory PostgreSQL (synthetic data only).

### Documentation
- README, DEPLOYMENT, EXTERNAL_CREDENTIALS, OWNER_CONFIRMATION, MODULE_AUDIT,
  TESTING_REPORT, rewritten `supabase/README.md`; agent docs and n8n templates
  use placeholders instead of a real project URL.
