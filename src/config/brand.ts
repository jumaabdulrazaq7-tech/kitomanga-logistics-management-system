/**
 * KITOMANGA LOGISTICS — static brand defaults.
 *
 * These are only fallbacks used before company settings load from the
 * database. Everything a business owner may need to change (name, logo,
 * contacts, prefixes, colours, footers) lives in `company_settings` and is
 * edited from Company Settings. Do not hardcode business details elsewhere.
 *
 * Colour values were sampled from the supplied official logo
 * (kitomanga-logo-transparent.png) and the site's theme colour on
 * https://kitomangalogistics.com (meta theme-color #022B6F).
 */
export const BRAND = {
  companyName: 'KITOMANGA LOGISTICS',
  shortName: 'KITOMANGA',
  code: 'KML',
  storagePrefix: 'kml',
  website: 'https://kitomangalogistics.com',
  /** Public address of this app, used for links when it runs inside the native app shells. */
  appUrl: 'https://app.kitomangalogistics.com',
  colors: {
    primary: '#023A99', // logo blue
    secondary: '#D90714', // logo red
    navy: '#022B6F', // website theme colour
  },
} as const

/** Default document prefixes (editable in Company Settings). */
export const DEFAULT_DOCUMENT_PREFIXES = {
  shipment: `${BRAND.code}-SHP`,
  invoice: `${BRAND.code}-INV`,
  receipt: `${BRAND.code}-RCP`,
  packingList: `${BRAND.code}-PL`,
  grn: `${BRAND.code}-GRN`,
  customer: `${BRAND.code}-CUS`,
} as const
