# Items requiring owner confirmation

The official website (https://kitomangalogistics.com, checked 2026-12-01) states
that verified contact details have not yet been published: phone, WhatsApp,
email, business hours and the Dubai / Tanzania office addresses all read
"Awaiting verification" / "Official address has not been provided". Nothing
below was invented; each field is blank or a neutral default until confirmed.

## Company information (enter in Company Settings)

| Item | Current value | Action |
|------|---------------|--------|
| Legal company name | `KITOMANGA LOGISTICS` (brand name from brief and website) | Confirm registered legal name (e.g. "… Ltd") |
| Business type line | `Cargo & Logistics` | Confirm wording for documents |
| Dubai office address / phone / email | blank | Supply verified details |
| Tanzania office address / phone / email | blank | Supply verified details |
| Main phone, WhatsApp, email | blank | Supply verified details |
| Website | `https://kitomangalogistics.com` | Confirm |
| TIN / VAT / registration number | blank | Supply |
| Bank name, account name/number, SWIFT, IBAN | blank | Supply |
| Payment instructions, invoice / receipt / packing-list footers | blank | Supply wording |
| Terms and conditions | blank | Supply (website has a T&C page not yet reviewed) |
| Branches | none | Supply list |

## Business rules kept from the original system (please confirm)

| Rule | Current behaviour |
|------|------------------|
| Default invoice currency | TZS (USD and AED also supported) |
| Default route | Origin "Dubai, UAE" → destination country "Tanzania" (matches website corridor) |
| Destination cities list | Dar es Salaam, Zanzibar, Arusha, Dodoma, Mwanza, Mbeya, Morogoro, Tanga, Kigoma, Tabora, Mtwara, Iringa, Moshi, Songea, Other |
| Shipment statuses | Received at Dubai Office → Packed → Dispatched from Dubai → On Transit → In Customs → Arrived at Tanzania Office → Delivered |
| Pricing | Air by KG, sea by CBM, in USD with dated rate history; **no rates are pre-loaded** — set them in Company Settings |
| Exchange-rate policy | Require today's rate before invoicing |
| Payment methods | Bank Transfer, Cash, M-Pesa, Tigopesa, Airtel Money, Cheque, Online Transfer (editable) |
| Document date time zone | Asia/Dubai (could be Africa/Dar_es_Salaam) |
| Item sticker size | 60 × 40 mm default |
| Receipt paper size | Changed from A5 to A4 per brief |

## Roles

The database supports three roles: **Admin**, **Manager**, **Operations Staff**
(with optional per-user custom permissions). The brief lists Super Admin,
Manager, Accountant, Warehouse Staff, Operations Staff, Customer Service and
Customer. Current mapping:

| Requested role | Today |
|----------------|-------|
| Super Admin | Admin |
| Manager | Manager |
| Operations Staff | Operations Staff |
| Accountant | Not a database role. An "Accountant" permission set exists in the frontend only. Use Operations Staff + custom permissions, or approve adding the role |
| Warehouse Staff | Operations Staff + custom permissions (packing/storage) |
| Customer Service | Operations Staff + custom permissions (customers/shipments view) |
| Customer | Not supported (no customer portal); public tracking only |

Please decide whether to add Accountant / Warehouse / Customer Service as
first-class roles; that needs a migration and RLS review.

## Brand

- Colours were sampled from the supplied logo (blue `#023A99`, red `#D90714`)
  and the site theme colour (`#022B6F`). Confirm or provide official brand
  guide values.
- The website's fonts could not be read; the app uses **Inter**. Confirm.
- The supplied "transparent" logo file actually had a white background; a
  transparent version was generated. A vector (SVG/AI/PDF) master would give
  sharper prints.

## Website observations (outside this project)

- About, contact and services pages declare canonical / og:url values pointing
  to `https://example.com/...` instead of kitomangalogistics.com.
