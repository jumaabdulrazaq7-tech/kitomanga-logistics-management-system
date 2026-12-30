// Automated browser check against the local PGlite-backed emulation.
// Usage: pnpm e2e   (builds with a fake backend URL, serves dist/, drives Chromium)
import { createRequire } from 'node:module'
import { execSync as sh } from 'node:child_process'

// Playwright is used from the machine's global install (not a project
// dependency) so it matches the locally installed Chromium.
async function loadPlaywright() {
  try { return await import('playwright') } catch {
    const globalRoot = sh('npm root -g').toString().trim()
    return createRequire(globalRoot + '/')('playwright')
  }
}
const { chromium } = await loadPlaywright()
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createBackend, ADMIN_EMAIL, ADMIN_ID } from './localBackend.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const outDir = process.env.E2E_OUT || path.join(root, 'test-results/e2e')
fs.mkdirSync(outDir, { recursive: true })
const BACKEND = 'https://kml-backend.test'
const PORT = 4179
// Serve pages with the production Content-Security-Policy from vercel.json
// (Supabase origins pointed at the fake backend) so a CSP that would break
// the live app fails this run.
const vercelHeaders = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).headers
const productionCsp = vercelHeaders.flatMap(rule => rule.headers).find(h => h.key === 'Content-Security-Policy')?.value ?? ''
const CSP = productionCsp.replaceAll('https://*.supabase.co', BACKEND).replaceAll('wss://*.supabase.co', BACKEND.replace('https:', 'wss:'))
if (!CSP.includes("default-src")) throw new Error('vercel.json has no Content-Security-Policy header')

execSync('pnpm exec vite build --outDir dist-e2e --emptyOutDir', {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, VITE_SUPABASE_URL: BACKEND, VITE_SUPABASE_PUBLISHABLE_KEY: 'local-test-publishable-key' },
})
const server = spawn('pnpm', ['exec', 'vite', 'preview', '--outDir', 'dist-e2e', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore', env: { ...process.env, PORT: String(PORT) } })
await new Promise(resolve => setTimeout(resolve, 2500))

const backend = await createBackend()
const browser = await chromium.launch()
const results = []
const consoleErrors = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ` — ${detail}` : ''}`) }
const step = async (name, fn) => { try { await fn(); record(name, true) } catch (error) { record(name, false, error.message.split('\n').slice(0, 3).join(' | ')); try { await pageRef?.keyboard.press('Escape'); await pageRef?.screenshot({ path: path.join(outDir, `fail-${results.length}.png`) }) } catch {} } }
let pageRef

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  // The installed Windows app's web view refuses fetch() on blob: URLs ("Failed to fetch"); behave the same here.
  await context.addInitScript(() => {
    const realFetch = window.fetch.bind(window)
    window.fetch = (input, init) => String(input instanceof Request ? input.url : input).startsWith('blob:') ? Promise.reject(new TypeError('Failed to fetch')) : realFetch(input, init)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', error => consoleErrors.push(error.message))
  await page.route(`${BACKEND}/**`, async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    const binary = /\/storage\/v1\/|\/functions\/v1\/(shared-document|send-document-email)/.test(req.url())
      ? await backend.handleBinary(req.method(), req.url(), req.headers(), req.postDataBuffer())
      : null
    if (binary) {
      const cors = { 'access-control-allow-origin': '*', ...(binary.headers ?? {}) }
      if (binary.bytes) return route.fulfill({ status: binary.status, contentType: binary.contentType, headers: cors, body: binary.bytes })
      return route.fulfill({ status: binary.status, contentType: 'application/json', headers: cors, body: JSON.stringify(binary.json) })
    }
    const res = await backend.handle(req.method(), req.url(), req.headers(), req.postData())
    await route.fulfill({ status: res.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/*' }, body: res.body === null ? '' : JSON.stringify(res.body) })
  })
  await page.route(`http://localhost:${PORT}/**`, async route => {
    if (route.request().resourceType() !== 'document') return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': CSP } })
  })
  // Google Fonts may be unreachable in CI; don't let it block rendering.
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  return { context, page }
}

const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: false })

try {
  const { page } = await newPage({ width: 1440, height: 900 })
  pageRef = page
  await page.goto(`http://localhost:${PORT}/`)

  await step('login page shows KITOMANGA branding and no TCAST text', async () => {
    await page.getByRole('heading', { name: 'Welcome Back' }).waitFor()
    const text = await page.locator('body').innerText()
    if (/tcast/i.test(text)) throw new Error('TCAST text found on login page')
    if (!text.includes('KITOMANGA')) throw new Error('KITOMANGA not shown')
    if (!(await page.title()).includes('KITOMANGA')) throw new Error(`title: ${await page.title()}`)
    await page.waitForTimeout(1800) // let the sign-in entrance animation finish
    await shot(page, '01-login-desktop')
  })

  await step('wrong password is rejected with a clear message', async () => {
    await page.fill('#login-identifier', ADMIN_EMAIL)
    await page.fill('#login-password', 'wrong-password')
    await page.click('button[type=submit]')
    await page.getByRole('alert').waitFor()
  })

  await step('staff can sign in and reach the dashboard', async () => {
    await page.fill('#login-password', 'Demo-Passw0rd!')
    await page.click('button[type=submit]')
    await page.locator('.desktop-topbar').getByText('Dashboard').first().waitFor({ timeout: 15000 })
    await page.waitForTimeout(800)
    await shot(page, '02-dashboard-desktop')
  })

  // The sidebar groups screens like the Horse Cargo app (one group open at a time),
  // so open the group that holds the screen first.
  const navItem = async label => {
    const aside = page.locator('aside')
    const item = aside.getByRole('button', { name: label, exact: true })
    if (!(await item.isVisible())) {
      for (const toggle of await aside.locator('.menu-group-toggle').all()) {
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
        if (await item.isVisible()) break
      }
    }
    return item
  }
  const nav = async label => { await (await navItem(label)).click(); await page.waitForTimeout(600) }

  await step('shipments list shows server-assigned KML-SHP numbers', async () => {
    await nav('Shipments')
    await page.getByText(/KML-SHP-\d{8}-0001/).first().waitFor()
    await shot(page, '03-shipments')
  })

  await step('quick views choose which shipments are listed', async () => {
    const views = page.getByRole('group', { name: 'Choose which shipments to view' })
    const rows = page.locator('tbody tr').filter({ hasText: /KML-SHP-/ })
    for (const label of ['In progress', 'Not fully paid', 'Paid', 'Arrived', 'On Hold', 'All']) {
      const button = views.getByRole('button', { name: new RegExp(`^${label}`) })
      await button.click()
      if (await button.getAttribute('aria-pressed') !== 'true') throw new Error(`${label} is not selected`)
      const count = Number((await button.innerText()).match(/\d+/)[0])
      if (await rows.count() !== Math.min(count, 50)) throw new Error(`${label} says ${count} but lists ${await rows.count()}`)
      if (label === 'Not fully paid') { await page.waitForTimeout(300); await shot(page, '03b-shipments-view') }
    }
  })

  await step('shipments can be sorted newest, oldest or by customer', async () => {
    const sort = page.getByLabel('Sort shipments')
    if (await sort.inputValue() !== 'newest') throw new Error('default order is not newest first')
    const listed = () => page.locator('tbody tr td:first-child').allInnerTexts()
    const newest = await listed()
    await sort.selectOption('oldest')
    const oldest = await listed()
    if (newest.length < 2 || oldest.join() !== [...newest].reverse().join()) throw new Error(`newest: ${newest} / oldest: ${oldest}`)
    await shot(page, '03c-shipments-oldest-first')
    await sort.selectOption('customer-asc')
    const names = await page.locator('tbody tr td:nth-child(2)').allInnerTexts()
    if (names.join() !== [...names].sort().join()) throw new Error(`customer order: ${names}`)
    await sort.selectOption('newest')
  })

  await step('shipment detail opens with items and payment', async () => {
    await page.getByText(/KML-SHP-\d{8}-0001/).first().click()
    await page.waitForTimeout(800)
    await page.getByText(/KML-INV-\d{8}-0001|KML-RCP-\d{8}-0001/).first().waitFor()
    await shot(page, '04-shipment-detail')
  })

  await step('an ordinary staff member can edit a shipment and Change History shows who did it', async () => {
    await backend.q("select set_config('request.jwt.claim.sub', '', false)")
    await backend.q("update public.staff_profiles set role='Operations Staff' where id in (select id from auth.users where email=$1)", ['admin@example.test'])
    try {
    await page.reload()
    await page.locator('aside').waitFor()
    await nav('Shipments')
    await page.getByText(/KML-SHP-\d{8}-0001/).first().click()
    await page.getByRole('button', { name: 'Edit Shipment' }).click()
    await page.getByLabel('Shipment notes').fill('Customer asked to hold at the Dar office')
    await page.getByLabel('Reason for correction *').fill('Customer called')
    await page.getByRole('button', { name: 'Save changes' }).click()
    const history = page.getByTestId('shipment-change-history')
    await history.getByText(/Shipment edited \(invoice revision \d+\)/).first().waitFor({ timeout: 15000 })
    await history.getByText('Customer called').waitFor()
    await history.scrollIntoViewIfNeeded()
    await shot(page, '04b-change-history')
    await page.getByRole('button', { name: 'Update Status' }).first().click()
    await page.getByText(/Correct the status \(skip or go back\)/).click()
    await page.getByRole('radiogroup', { name: 'Status correction' }).getByText('Delivered').waitFor()
    await shot(page, '04c-staff-status-correction')
    await page.keyboard.press('Escape')
    } finally {
      await backend.q("select set_config('request.jwt.claim.sub', '', false)")
    await backend.q("update public.staff_profiles set role='Admin' where id in (select id from auth.users where email=$1)", ['admin@example.test'])
      await page.reload()
      await page.locator('aside').waitFor()
    }
  })

  await step('Staff Management shows when each user logged in', async () => {
    await nav('Staff Management')
    const history = page.getByTestId('staff-login-history')
    await history.getByRole('row').nth(1).waitFor({ timeout: 15000 })
    const [row] = await backend.q("select count(*)::int n from public.staff_login_events where event = 'LOGIN'")
    if (row.n < 1) throw new Error('login was not recorded')
    await history.scrollIntoViewIfNeeded()
    await shot(page, '04e-login-history')
  })

  await step('a website review waits for approval and appears on the website after an Admin approves it', async () => {
    await backend.q("select public.submit_customer_review('Asha M', 5, 'Huduma nzuri sana, mzigo ulifika salama.', 'Dar es Salaam', 'sw', 'qr')")
    await nav('Customer Reviews')
    await page.getByText('Huduma nzuri sana, mzigo ulifika salama.').waitFor({ timeout: 15000 })
    await shot(page, '04d-customer-reviews')
    await page.getByRole('button', { name: 'Approve · show on website' }).click()
    await page.getByRole('tab', { name: /On website/ }).click()
    await page.getByText('Huduma nzuri sana, mzigo ulifika salama.').waitFor()
    const [row] = await backend.q('select public.get_public_reviews(10) as r')
    if (row.r.count !== 1) throw new Error('approved review is not public')
  })

  await step('customers list shows KML-CUS numbers', async () => {
    await nav('Customers')
    await page.getByText('Demo Customer One').first().waitFor()
    const text = await page.locator('main').innerText()
    if (!/KML-CUS-0001/.test(text)) throw new Error('customer number not visible')
    await shot(page, '05-customers')
  })

  await step('clicking a customer name opens their profile with shipments, money owed and documents', async () => {
    await page.locator('main table').getByTitle('Open customer profile').filter({ hasText: 'Demo Customer One' }).first().click()
    await page.getByText('Amount owed').waitFor()
    const text = await page.locator('main').innerText()
    if (!/KML-CUS-0001/.test(text)) throw new Error('customer number not on profile')
    if (!/KML-SHP-\d{8}-0001/.test(text)) throw new Error('customer shipment not listed')
    await shot(page, '05b-customer-profile')
    await page.getByRole('button', { name: /^Documents/ }).last().click()
    await page.locator('main').getByText('Invoice', { exact: true }).first().waitFor()
    await page.waitForTimeout(300)
    await shot(page, '05c-customer-documents')
    // Several documents at once: view together, download as one PDF, send all on WhatsApp.
    await page.getByRole('button', { name: /^Invoices/ }).click()
    await page.getByRole('checkbox', { name: 'Select all shown documents' }).check()
    await page.getByRole('button', { name: /^All/ }).click()
    await page.getByRole('checkbox', { name: /^Select Receipt / }).first().check()
    await page.getByRole('checkbox', { name: /^Select Statement / }).check()
    const bar = page.getByTestId('bulk-document-bar')
    const picked = Number((/(\d+) selected/.exec(await bar.innerText()) ?? [])[1])
    if (!(picked >= 3)) throw new Error(`selected ${picked}`)
    await shot(page, '05e-customer-documents-selected')
    await bar.getByRole('button', { name: 'View together' }).click()
    await page.locator('iframe, object, embed').first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(500)
    await shot(page, '05f-customer-documents-viewed-together')
    const [bundle] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: 'Download', exact: true }).first().click()])
    if (!/^Documents-KML-CUS-0001-\d+-\d{4}-\d{2}-\d{2}\.pdf$/.test(bundle.suggestedFilename())) throw new Error(`bundle file ${bundle.suggestedFilename()}`)
    const { PDFDocument } = await import('pdf-lib')
    const pages = (await PDFDocument.load(fs.readFileSync(await bundle.path()))).getPageCount()
    if (pages < picked) throw new Error(`merged PDF has ${pages} pages for ${picked} documents`)
    await page.getByRole('button', { name: 'Close' }).click()
    const [single] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), bar.getByRole('button', { name: 'Download (1 PDF)' }).click()])
    if (!single.suggestedFilename().startsWith('Documents-KML-CUS-0001-')) throw new Error(`download ${single.suggestedFilename()}`)
    const before = Number((await backend.q('select count(*)::int as n from public.document_shares'))[0].n)
    await bar.getByRole('button', { name: /WhatsApp \/ Email/ }).click()
    const sendDialog = page.getByRole('dialog', { name: /^Send \d+ documents?$/ })
    await sendDialog.getByPlaceholder('+255 7xx xxx xxx').fill('0700 000 001')
    await shot(page, '05g-customer-documents-send-whatsapp')
    await page.context().route('https://wa.me/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>WhatsApp</p>' }))
    const [waPopup] = await Promise.all([page.context().waitForEvent('page'), sendDialog.getByRole('button', { name: 'Open WhatsApp' }).click()])
    await waPopup.waitForURL(/wa\.me/, { timeout: 30000 })
    const waUrl = new URL(waPopup.url())
    const waText = waUrl.searchParams.get('text') ?? ''
    const links = waText.match(/\?document=[0-9a-f]{64}/g) ?? []
    if (waUrl.pathname !== '/255700000001' || links.length !== picked || !/Ankara \(Invoice\)/.test(waText) || !/Taarifa ya akaunti/.test(waText)) throw new Error(`whatsapp ${waUrl.pathname}: ${waText}`)
    await waPopup.close()
    const after = Number((await backend.q('select count(*)::int as n from public.document_shares'))[0].n)
    if (after - before !== picked) throw new Error(`${after - before} shares recorded for ${picked} documents`)
    await sendDialog.getByTestId('bulk-share-result').waitFor()
    await shot(page, '05h-customer-documents-sent')
    await page.keyboard.press('Escape')
    await bar.getByRole('button', { name: 'Clear' }).click()
    await page.getByRole('button', { name: /^Payments/ }).last().click()
    await page.locator('main').getByText(/KML-RCP-\d{8}-0001/).first().waitFor()
    await page.waitForTimeout(300)
    await shot(page, '05d-customer-payments')
    await nav('Customers')
  })

  await step('new customer can be registered and gets the next KML-CUS number', async () => {
    await page.getByRole('button', { name: /add customer|new customer/i }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    const inputs = dialog.locator('input')
    await inputs.nth(0).fill('Demo Customer Three')
    for (let i = 1; i < await inputs.count(); i++) {
      const type = await inputs.nth(i).getAttribute('type')
      const placeholder = (await inputs.nth(i).getAttribute('placeholder')) || ''
      if (type === 'email') continue
      if (/phone|\+255/i.test(placeholder)) await inputs.nth(i).fill('+255 700 000 003')
      else if (!(await inputs.nth(i).inputValue())) await inputs.nth(i).fill('Synthetic')
    }
    const city = dialog.locator('select').first()
    await city.selectOption({ index: 1 })
    await dialog.getByRole('button', { name: /save|add|create/i }).last().click()
    await page.getByText('KML-CUS-0003').first().waitFor({ timeout: 8000 })
  })

  await step('customers are listed A–Z by default and can be sorted Z–A, newest or oldest', async () => {
    const contacts = async () => (await page.locator('main table tbody tr td:nth-child(2) > div:first-child').allInnerTexts()).map(text => text.trim()).filter(Boolean)
    const sort = page.getByLabel('Sort customers')
    if (await sort.inputValue() !== 'name-asc') throw new Error('default sort is not Name A–Z')
    const az = await contacts()
    if (az.join('|') !== 'Demo Customer One|Demo Customer Three|Demo Customer Two') throw new Error(`A–Z order: ${az.join(', ')}`)
    await shot(page, '05e-customers-a-z')
    await sort.selectOption('name-desc')
    const za = await contacts()
    if (za.join('|') !== 'Demo Customer Two|Demo Customer Three|Demo Customer One') throw new Error(`Z–A order: ${za.join(', ')}`)
    await sort.selectOption('newest')
    if ((await contacts())[0] !== 'Demo Customer Three') throw new Error('newest first is wrong')
    await sort.selectOption('name-asc')
  })

  await step('payments page lists KML-RCP receipts', async () => {
    await nav('Payments')
    await page.getByText(/KML-RCP-\d{8}-0001/).first().waitFor()
    await shot(page, '06-payments')
  })

  await step('an unfinished shipment is kept as a draft and resumes where it stopped', async () => {
    const shipmentsBefore = (await backend.q('select count(*)::int n from public.shipments'))[0].n
    await nav('Dashboard')
    await page.getByRole('button', { name: /Add Shipment/ }).click()
    await page.getByLabel('Customer Name *').fill('Draft Customer')
    await page.locator('main').getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: /sea cargo/i }).first().click()
    await page.locator('main').getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByLabel('Description *').fill('Draft carton')
    await page.getByTestId('draft-status').getByText(/Draft saved at/).waitFor({ timeout: 8000 })
    await page.waitForTimeout(1800)
    await nav('Customers')
    await page.waitForTimeout(800)
    const rows = await backend.q('select customer_label, current_step, shipping_method, form_data from public.shipment_drafts')
    if (rows.length !== 1 || rows[0].customer_label !== 'Draft Customer' || rows[0].current_step !== 2 || rows[0].shipping_method !== 'Sea Cargo')
      throw new Error(`draft not saved: ${JSON.stringify(rows)}`)
    if (rows[0].form_data.items?.[0]?.description !== 'Draft carton') throw new Error('item description not in draft')
    if ((await backend.q('select count(*)::int n from public.shipments'))[0].n !== shipmentsBefore) throw new Error('draft created a shipment')
    await nav('Shipments')
    const panel = page.getByRole('region', { name: 'Unfinished shipments' })
    await panel.getByText('Draft Customer').waitFor()
    await shot(page, '07a-shipment-drafts')
    await page.reload()
    await panel.getByText('Draft Customer').waitFor({ timeout: 15000 })
    await panel.getByRole('button', { name: 'Continue' }).click()
    await page.getByLabel('Description *').waitFor()
    if (await page.getByLabel('Description *').inputValue() !== 'Draft carton') throw new Error('item not restored')
    await page.getByText('Continuing your saved draft.').waitFor()
    await shot(page, '07b-draft-resumed')
    await page.getByRole('button', { name: 'Discard draft' }).first().click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard draft' }).click()
    await page.getByText('Draft discarded.').waitFor()
    await page.waitForTimeout(800)
    if ((await backend.q('select count(*)::int n from public.shipment_drafts'))[0].n !== 0) throw new Error('draft not deleted')
  })

  await step('phones can be charged per piece in TZS next to cargo charged by KG', async () => {
    await nav('Dashboard')
    await page.getByRole('button', { name: /Add Shipment/ }).click()
    const main = page.locator('main')
    const next = () => main.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByLabel('Customer Name *').fill('Phone Customer')
    await next()
    await next() // Air Cargo, charged by KG
    await page.getByLabel('Description *').first().fill('Clothes')
    await page.getByRole('button', { name: '+ Add Another Item' }).click()
    await page.getByLabel('Description *').nth(1).fill('Phones')
    await page.getByLabel('Quantity *').nth(1).fill('5')
    await page.getByLabel('How item 2 is charged').selectOption('PER_ITEM')
    await page.getByLabel('Price per piece *').fill('50000')
    await page.getByLabel('Price currency for item 2').selectOption('TZS')
    await page.getByText('TZS 250,000').first().waitFor()
    await shot(page, '07c-per-piece-items')
    await next()
    await page.getByLabel('Total Weight (KG) *').fill('10')
    await next()
    await page.getByTestId('per-item-breakdown').getByText('USD 196.15').waitFor()
    await shot(page, '07d-per-piece-pricing')
    await next() // to currency (USD)
    await next() // to review
    await shot(page, '07d2-per-piece-review')
    await next() // to create
    await main.getByRole('button', { name: 'Create Shipment & Invoice' }).click()
    await page.getByText('Shipment Created Successfully').waitFor({ timeout: 15000 })
    const [row] = await backend.q("select id, base_amount_usd, per_item_amount_usd, invoice_amount from public.shipments where customer_name_snapshot = 'Phone Customer'")
    // 10 kg x USD 10 + 5 x TZS 50,000 (USD 96.15 at 2,600) on a USD invoice.
    if (Number(row.base_amount_usd) !== 196.15 || Number(row.per_item_amount_usd) !== 96.15 || Number(row.invoice_amount) !== 196.15)
      throw new Error(`wrong totals: ${JSON.stringify(row)}`)
    const items = await backend.q('select description, charge_basis, unit_price, price_currency, unit_price_usd, line_amount_usd from public.shipment_items where shipment_id = $1 order by sort_order', [row.id])
    if (items[1].charge_basis !== 'PER_ITEM' || items[1].price_currency !== 'TZS' || Number(items[1].unit_price) !== 50000 || items[0].charge_basis !== 'MEASUREMENT')
      throw new Error(`wrong items: ${JSON.stringify(items)}`)
  })

  await step('other charges are added while creating a shipment and later from its invoice', async () => {
    await nav('Dashboard')
    await page.getByRole('button', { name: /Add Shipment/ }).click()
    const main = page.locator('main')
    const next = () => main.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByLabel('Customer Name *').fill('Charges Customer')
    await next()
    await next() // Air Cargo
    await page.getByLabel('Description *').first().fill('Clothes')
    await next()
    await page.getByLabel('Total Weight (KG) *').fill('10')
    await next()
    await next() // to currency (USD), base USD 100
    await main.getByRole('button', { name: '+ Add Charge' }).click()
    await page.getByLabel('Name of charge 1').fill('Transport')
    await page.getByLabel('Amount of charge 1').fill('52000')
    await page.getByLabel('Currency of charge 1').selectOption('TZS')
    await page.getByText('On the invoice: $ 20.00').waitFor()
    await page.getByTestId('wizard-total-due').getByText('$ 120.00').waitFor()
    await page.getByTestId('wizard-total-due').scrollIntoViewIfNeeded()
    await shot(page, '07h-create-with-charges')
    await next()
    await main.getByText('Transport').waitFor()
    await next()
    await main.getByRole('button', { name: 'Create Shipment & Invoice' }).click()
    await page.getByText('Shipment Created Successfully').waitFor({ timeout: 15000 })
    await main.getByText('$ 120.00').waitFor()
    await main.getByRole('button', { name: 'View Shipment / Invoice' }).click()
    await page.getByRole('button', { name: 'Add Charges to Invoice' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add Charges to Invoice' })
    await dialog.getByRole('button', { name: 'Save Charges' }).click()
    await dialog.getByText('Add at least one charge.').waitFor()
    await dialog.getByLabel('Name of charge 1').fill('Customs clearance')
    await dialog.getByLabel('Amount of charge 1').fill('35')
    await dialog.getByRole('button', { name: '+ Add Another Charge' }).click()
    await dialog.getByLabel('Type of charge 2').selectOption('warehouse')
    await dialog.getByLabel('Amount of charge 2').fill('12.5')
    await dialog.getByTestId('new-invoice-total').getByText('$ 167.50').waitFor()
    await shot(page, '07i-add-charges-to-invoice')
    await dialog.getByRole('button', { name: 'Save Charges' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await main.getByText('$ 167.50').first().waitFor()
    await main.getByText('Warehouse Charges').scrollIntoViewIfNeeded()
    await shot(page, '07j-invoice-with-charges')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Print Invoice', exact: true }).click()])
    await download.saveAs(path.join(outDir, 'invoice-with-charges.pdf'))
    const rows = await backend.q("select c.amount, c.note from public.cargo_extra_charges c join public.shipments s on s.id = c.shipment_id where s.customer_name_snapshot = 'Charges Customer' and c.status = 'ACTIVE' and c.charge_direction = 'billable_to_customer' order by c.amount")
    if (rows.map(row => Number(row.amount)).join() !== '12.5,20,35' || rows[1].note !== 'Entered as TZS 52000') throw new Error(JSON.stringify(rows))
  })

  await step('cargo received earlier is entered with its date, and the date can be changed later', async () => {
    const dayBefore = days => new Date(Date.now() + 4 * 3600_000 - days * 86400_000).toISOString().slice(0, 10)
    const received = dayBefore(10)
    const corrected = dayBefore(12)
    await nav('Dashboard')
    await page.getByRole('button', { name: /Add Shipment/ }).click()
    const main = page.locator('main')
    const next = () => main.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByLabel('Customer Name *').fill('Old Cargo Customer')
    await next()
    await next()
    await page.getByLabel('Description *').first().fill('Carton received earlier')
    await next()
    await page.getByLabel('Total Weight (KG) *').fill('5')
    await next()
    await next()
    await next() // to review
    await page.getByTestId('shipment-date').fill(received)
    await main.getByText(received).first().waitFor()
    await shot(page, '20a-backdated-shipment-review')
    await next()
    await main.getByRole('button', { name: 'Create Shipment & Invoice' }).click()
    await page.getByText('Shipment Created Successfully').waitFor({ timeout: 15000 })
    const [row] = await backend.q("select tracking_number, created_at from public.shipments where customer_name_snapshot = 'Old Cargo Customer'")
    if (row.created_at !== received) throw new Error(`shipment date not saved: ${JSON.stringify(row)}`)
    await nav('Shipments')
    await page.locator('main').getByText(row.tracking_number, { exact: true }).first().click()
    await page.getByRole('button', { name: 'Edit Shipment' }).click()
    await page.getByTestId('edit-shipment-date').fill(corrected)
    await page.getByLabel('Reason for correction *').fill('Cargo arrived two days earlier')
    await shot(page, '20b-edit-shipment-date')
    await page.getByRole('button', { name: 'Save changes' }).click()
    const history = page.getByTestId('shipment-change-history')
    await history.getByText('Shipment date changed').waitFor({ timeout: 15000 })
    await history.getByText('Cargo arrived two days earlier').waitFor()
    await history.scrollIntoViewIfNeeded()
    await shot(page, '20c-shipment-date-history')
    const [after] = await backend.q("select created_at, invoice_revision from public.shipments where customer_name_snapshot = 'Old Cargo Customer'")
    if (after.created_at !== corrected || Number(after.invoice_revision) !== 1) throw new Error(`date not changed: ${JSON.stringify(after)}`)
  })

  await step('storage shows which cargo is in Dubai and which is in Dar es Salaam', async () => {
    const [arrived] = await backend.q("select id from public.shipments where customer_name_snapshot = 'Phone Customer'")
    await backend.q("select set_config('app.status_transition_authorized', 'true', false)")
    await backend.q("update public.shipments set status = 'ARRIVED' where id = $1", [arrived.id])
    await nav('Storage')
    const locations = page.getByRole('group', { name: 'Filter by location' })
    await locations.getByRole('button', { name: /Dar es Salaam/ }).click()
    const table = page.locator('table')
    await table.getByText('Phones').waitFor()
    await table.getByText('Dar 5 PCS').waitFor()
    await table.getByText('Carton of spare parts').first().waitFor({ state: 'detached' })
    await shot(page, '07e-storage-dar')
    await locations.getByRole('button', { name: /^Dubai/ }).click()
    await table.getByText('Carton of spare parts').first().waitFor()
    await table.getByText('Phones').first().waitFor({ state: 'detached' })
    await shot(page, '07f-storage-dubai')
  })

  await step('packing list can be created with a KML-PL number', async () => {
    await nav('Packing Lists')
    await shot(page, '07-packing-lists')
    await page.getByRole('button', { name: 'New Packing List' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.locator('input').first().fill('Synthetic sea batch')
    await dialog.locator('input').first().press('Enter')
    await page.getByText(/KML-PL-\d{8}-0001/).first().waitFor({ timeout: 8000 })
  })

  await step('packing list PDF downloads', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Print', exact: true }).first().click()])
    await download.saveAs(path.join(outDir, 'packing-list.pdf'))
    if (fs.statSync(path.join(outDir, 'packing-list.pdf')).size < 2000) throw new Error('packing list PDF is unexpectedly small')
  })

  await step('company settings save to the real schema (all tabs)', async () => {
    await nav('Company Settings')
    await page.getByRole('button', { name: 'Branding' }).click()
    await shot(page, '08-settings-branding')
    await page.getByRole('button', { name: 'Documents & Numbering' }).click()
    await page.getByText('KML-INV-').first().waitFor()
    await shot(page, '09-settings-documents')
    await page.getByRole('button', { name: 'Company', exact: true }).click()
    await page.getByLabel('Short Name (sidebar, labels)').fill('KITOMANGA')
    await page.getByRole('button', { name: 'Add branch' }).click()
    await page.getByLabel('Branch name').fill('Synthetic Branch')
    await page.getByRole('button', { name: 'Save Company Settings' }).click()
    await page.getByText('Company settings saved.').waitFor({ timeout: 8000 })
    const saved = (await backend.q("select short_name, branches from public.company_settings where id='default'"))[0]
    if (saved.branches?.[0]?.name !== 'Synthetic Branch') throw new Error(`branches not saved: ${JSON.stringify(saved.branches)}`)
    await shot(page, '10-settings-company')
  })

  await step('invoice, shipping label and shipment receipt PDFs download', async () => {
    await nav('Shipments')
    await page.getByText(/KML-SHP-\d{8}-0001/).first().click()
    await page.waitForTimeout(800)
    const before = consoleErrors.length
    for (const [label, file] of [['Print Invoice', 'invoice.pdf'], ['Print Label', 'shipping-label.pdf'], ['Print Receipt', 'shipment-receipt.pdf']]) {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: label, exact: true }).click()])
      await download.saveAs(path.join(outDir, file))
      if (fs.statSync(path.join(outDir, file)).size < 2000) throw new Error(`${file} is unexpectedly small`)
    }
    if (consoleErrors.length > before) throw new Error(consoleErrors.slice(before).join(' | '))
  })

  await step('payment receipt PDF downloads from Payments', async () => {
    await nav('Payments')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTitle('Print Receipt').first().click()])
    await download.saveAs(path.join(outDir, 'payment-receipt.pdf'))
  })

  const openShipment = async number => {
    await nav('Shipments')
    await page.locator('main').getByText(new RegExp(`KML-SHP-\\d{8}-${number}`)).first().click()
    await page.getByText('Status & Audit Timeline').waitFor()
  }
  const changeStatus = async (label, fill) => {
    await page.getByTestId('timeline-status-button').click()
    const dialog = page.getByRole('dialog', { name: 'Change Shipment Status' })
    await dialog.getByRole('radio', { name: label, exact: true }).click()
    if (fill) await fill(dialog)
    await dialog.getByRole('button', { name: 'Update Status' }).click()
    await page.getByText(`Status updated to “${label}”`).waitFor({ timeout: 8000 })
    await dialog.waitFor({ state: 'detached' })
  }

  await step('clicking the status in the timeline changes In Transit to In Customs and records who and when', async () => {
    const [first] = await backend.q("select id from public.shipments where tracking_number like 'KML-SHP-%-0001'")
    await backend.q("select set_config('app.status_transition_authorized', 'true', false)")
    await backend.q("update public.shipments set status = 'ON_TRANSIT' where id = $1", [first.id])
    await page.reload()
    await page.locator('aside').waitFor({ timeout: 15000 })
    await openShipment('0001')
    await page.getByTestId('timeline-status-button').getByText('On Transit to Tanzania').waitFor()
    await page.getByTestId('timeline-status-button').click()
    await page.waitForTimeout(300)
    await shot(page, '16a-status-choices')
    await page.keyboard.press('Escape')
    const before = Date.now()
    await changeStatus('In Customs', async dialog => {
      await dialog.getByLabel('Customs Type').selectOption('SEA_PORT')
      await dialog.getByPlaceholder('Staff-only note; never shown publicly').fill('Agent informed')
    })
    const timeline = page.getByRole('list', { name: 'Status and audit history' })
    await timeline.getByText('from On Transit to Tanzania').first().waitFor()
    await timeline.getByText('Demo Administrator').first().waitFor()
    await page.getByTestId('timeline-status-button').getByText('In Customs').waitFor()
    const [row] = await backend.q("select previous_status, new_status, changed_by, changed_by_name, changed_at, internal_note from public.shipment_status_history where shipment_id = $1 and new_status = 'IN_CUSTOMS'", [first.id])
    if (row.previous_status !== 'ON_TRANSIT' || row.changed_by !== ADMIN_ID || row.changed_by_name !== 'Demo Administrator' || row.internal_note !== 'Agent informed')
      throw new Error(`wrong history: ${JSON.stringify(row)}`)
    if (Math.abs(new Date(row.changed_at).getTime() - before) > 60_000) throw new Error('wrong time')
    await shot(page, '16b-status-in-customs')
  })

  await step('the shipment can then be marked Delivered without reloading', async () => {
    await changeStatus('Customs Cleared')
    await changeStatus('Arrived at Tanzania Office')
    await changeStatus('Delivered', async dialog => {
      await dialog.getByLabel('Recipient Name').fill('Synthetic Collector')
    })
    await page.getByText('Delivery Confirmation').first().waitFor()
    const statuses = (await backend.q("select new_status from public.shipment_status_history where shipment_id in (select id from public.shipments where tracking_number like 'KML-SHP-%-0001') order by changed_at, id")).map(row => row.new_status)
    if (statuses.slice(-4).join(',') !== 'IN_CUSTOMS,CUSTOMS_CLEARED,ARRIVED,DELIVERED') throw new Error(`timeline: ${statuses.join(',')}`)
    await shot(page, '16c-status-delivered')
  })

  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
  const recordPayment = async (amount, file, expectedAttachments) => {
    await page.getByRole('button', { name: 'Record Payment' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Record Payment' })
    await dialog.locator('input[type=number]').fill(String(amount))
    await dialog.getByPlaceholder('e.g. M-Pesa or bank reference').fill(`REF-${amount}`)
    await dialog.getByTestId('payment-receipt-input').setInputFiles(file)
    await dialog.getByText(file.name).waitFor()
    if (file.mimeType === 'image/jpeg') await dialog.getByAltText('Receipt preview').waitFor()
    await shot(page, `17-payment-with-${file.name.split('.').pop()}`)
    await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), dialog.getByRole('button', { name: 'Record & Print Receipt' }).click()])
    const deadline = Date.now() + 15000
    while ((await backend.q('select count(*)::int n from public.payment_attachments'))[0].n < expectedAttachments) {
      if (Date.now() > deadline) throw new Error('receipt was not attached')
      await page.waitForTimeout(250)
    }
    await page.getByText('Proof of payment attached.').first().waitFor({ timeout: 10000 })
  }

  await step('a payment is recorded with a JPG receipt and another with a PDF receipt', async () => {
    await openShipment('0002')
    await recordPayment(40, { name: 'mpesa-slip.jpg', mimeType: 'image/jpeg', buffer: jpg }, 1)
    await recordPayment(30, { name: 'bank-slip.pdf', mimeType: 'application/pdf', buffer: pdf }, 2)
    const rows = await backend.q("select attachment.mime_type, attachment.file_name, payment.note from public.payment_attachments attachment join public.payment_records payment on payment.id = attachment.payment_id order by attachment.uploaded_at")
    if (rows.map(row => row.mime_type).join(',') !== 'image/jpeg,application/pdf') throw new Error(`attachments: ${JSON.stringify(rows)}`)
    if (!rows[0].note.includes('Ref: REF-40')) throw new Error('reference not saved')
    const stored = [...backend.files.keys()].filter(key => key.startsWith('payment-receipts/'))
    if (stored.length !== 2) throw new Error(`stored files: ${stored.join(', ')}`)
  })

  await step('the receipt can be previewed and downloaded from the payment', async () => {
    await page.getByRole('button', { name: 'Receipt', exact: true }).first().click()
    const dialog = page.getByRole('dialog', { name: /Proof of Payment/ })
    await dialog.locator('img, iframe').first().waitFor()
    await shot(page, '17c-receipt-preview')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), dialog.getByRole('link', { name: 'Download' }).click()])
    if (!/slip\.(jpg|pdf)$/.test(download.suggestedFilename())) throw new Error(`file name ${download.suggestedFilename()}`)
    await page.keyboard.press('Escape')
  })

  let sharedLink = ''
  await step('an invoice is shared by email with the PDF attached', async () => {
    await page.getByRole('button', { name: 'Share Documents' }).click()
    const dialog = page.getByRole('dialog', { name: 'Share Document' })
    await dialog.getByRole('tab', { name: /Email/ }).click()
    await dialog.getByPlaceholder('customer@example.com').fill('customer.two@example.test')
    const subject = await dialog.locator('input').nth(1).inputValue()
    if (!/^Invoice KML-INV-\d{8}-0002/.test(subject)) throw new Error(`subject: ${subject}`)
    await shot(page, '18a-share-email')
    await dialog.getByRole('button', { name: 'Send Email' }).click()
    await page.getByText(/emailed to customer\.two@example\.test/).waitFor({ timeout: 15000 })
    const sent = backend.sentEmails.at(-1)
    if (!sent || sent.to !== 'customer.two@example.test' || sent.bytes < 2000 || !/\?document=[0-9a-f]{64}/.test(sent.message)) throw new Error(`email: ${JSON.stringify(sent)}`)
    const [share] = await backend.q("select channel, email_status, recipient, created_by_name from public.document_shares order by created_at desc limit 1")
    if (share.channel !== 'EMAIL' || share.email_status !== 'SENT') throw new Error(`share: ${JSON.stringify(share)}`)
  })

  await step('an invoice is shared on WhatsApp with a secure link to the customer number', async () => {
    const dialog = page.getByRole('dialog', { name: 'Share Document' })
    await dialog.getByRole('tab', { name: /WhatsApp/ }).click()
    const phone = dialog.getByPlaceholder('+255 7xx xxx xxx')
    if (!(await phone.inputValue()).includes('700 000 002')) throw new Error('customer phone not used')
    await page.context().route('https://wa.me/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>WhatsApp</p>' }))
    const [popup] = await Promise.all([page.context().waitForEvent('page'), dialog.getByRole('button', { name: 'Open WhatsApp' }).click()])
    await popup.waitForURL(/wa\.me/, { timeout: 15000 })
    const url = new URL(popup.url())
    if (url.pathname !== '/255700000002') throw new Error(`number: ${url.pathname}`)
    const text = url.searchParams.get('text') ?? ''
    const match = /(http:\/\/localhost:\d+\/\?document=[0-9a-f]{64})/.exec(text)
    if (!match || !/Ankara \(Invoice\) yako KML-INV-\d{8}-0002/.test(text)) throw new Error(`message: ${text}`)
    sharedLink = match[1]
    await popup.close()
    await dialog.getByText('Shared links for').waitFor()
    await shot(page, '18b-share-whatsapp')
  })

  await step('the shared link opens and downloads the PDF without signing in, and stops after it is revoked', async () => {
    const { context: guest, page: visitor } = await newPage({ width: 390, height: 844 })
    await visitor.goto(sharedLink)
    await visitor.getByTestId('shared-document-number').getByText(/KML-INV-\d{8}-0002/).waitFor({ timeout: 15000 })
    await visitor.screenshot({ path: path.join(outDir, '18c-shared-document-phone.png') })
    const [download] = await Promise.all([visitor.waitForEvent('download'), visitor.getByRole('link', { name: 'Download PDF' }).click()])
    const file = path.join(outDir, 'shared-invoice.pdf')
    await download.saveAs(file)
    if (fs.statSync(file).size < 2000 || !fs.readFileSync(file).subarray(0, 4).equals(Buffer.from('%PDF'))) throw new Error('shared file is not the PDF')
    const dialog = page.getByRole('dialog', { name: 'Share Document' })
    await dialog.getByRole('button', { name: 'Revoke' }).first().click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
    await page.getByText('Link revoked.').waitFor()
    await visitor.goto(sharedLink)
    await visitor.getByText(/withdrawn/).waitFor({ timeout: 10000 })
    await visitor.goto(sharedLink.replace(/[0-9a-f]{8}$/, '00000000'))
    await visitor.getByText('This document link is not valid.').waitFor({ timeout: 10000 })
    await guest.close()
    await page.keyboard.press('Escape')
  })

  await step('dashboard shows money owed and collected, per currency', async () => {
    await nav('Dashboard')
    await page.getByText('Owed by customers').waitFor()
    const text = await page.locator('main').innerText()
    if (!/Collected today/i.test(text) || !/Unpaid Shipments/i.test(text)) throw new Error('money cards missing')
    await shot(page, '13-dashboard-money')
  })

  await step('shipments, payments and customers download as CSV', async () => {
    for (const [screen, label] of [['Shipments', 'Download Excel (CSV)'], ['Payments', 'Download CSV'], ['Customers', 'Download CSV']]) {
      await nav(screen)
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: label }).first().click()])
      const file = path.join(outDir, `${screen.toLowerCase()}.csv`)
      await download.saveAs(file)
      if (!/KML-/.test(fs.readFileSync(file, 'utf8'))) throw new Error(`${screen} CSV has no KML numbers`)
    }
  })

  await step('every financial report downloads as a PDF', async () => {
    await nav('Financial Reports')
    const picker = page.locator('main select').first()
    const reports = await picker.locator('option:not([disabled])').evaluateAll(options => options.map(option => [option.value, option.textContent]))
    if (reports.length < 16) throw new Error(`only ${reports.length} reports listed`)
    for (const [value, label] of reports) {
      await picker.selectOption(value)
      if (value === 'customer-statement') await page.locator('main select').nth(2).selectOption({ index: 1 })
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Download PDF' }).click()])
      const file = path.join(outDir, `report-${value}.pdf`)
      await download.saveAs(file)
      if (fs.readFileSync(file).subarray(0, 5).toString() !== '%PDF-') throw new Error(`${label} is not a PDF`)
      await page.getByRole('button', { name: 'Download PDF' }).waitFor()
    }
    await shot(page, '22a-financial-report')
  })

  await step('operations reports show cargo per period and download as PDF and CSV', async () => {
    await nav('Operations Reports')
    await page.getByText('Weight (kg)').first().waitFor()
    await shot(page, '22b-operations-cargo-moved')
    const picker = page.getByLabel('Choose report')
    for (const grouping of ['day', 'month', 'week']) {
      await page.getByLabel('Group by').selectOption(grouping)
      if (!(await page.locator('main tbody tr').count())) throw new Error(`no ${grouping} rows`)
    }
    for (const value of await picker.locator('option').evaluateAll(options => options.map(option => option.value))) {
      await picker.selectOption(value)
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Download PDF' }).click()])
      const file = path.join(outDir, `operations-${value}.pdf`)
      await download.saveAs(file)
      if (fs.readFileSync(file).subarray(0, 5).toString() !== '%PDF-') throw new Error(`${value} is not a PDF`)
      await page.getByRole('button', { name: 'Download PDF' }).waitFor()
    }
    await picker.selectOption('register')
    await shot(page, '22c-operations-register')
    const [csv] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Export Excel (CSV)' }).click()])
    await csv.saveAs(path.join(outDir, 'operations-register.csv'))
    if (!/KML-SHP-/.test(fs.readFileSync(path.join(outDir, 'operations-register.csv'), 'utf8'))) throw new Error('register CSV has no shipments')
  })

  await step('customer statement PDF opens from the customer profile', async () => {
    await nav('Customers')
    await page.locator('main table').getByTitle('Open customer profile').filter({ hasText: 'Demo Customer One' }).first().click()
    await page.getByRole('button', { name: 'Statement (PDF)' }).click()
    await page.getByText(/Statement · /).first().waitFor({ timeout: 15000 })
    await shot(page, '14-customer-statement')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Download' }).first().click()])
    await download.saveAs(path.join(outDir, 'customer-statement.pdf'))
    if (fs.statSync(path.join(outDir, 'customer-statement.pdf')).size < 2000) throw new Error('statement PDF is unexpectedly small')
    await page.getByRole('button', { name: 'Close' }).first().click()
  })

  await step('the customer profile pays the full balance of several invoices at once', async () => {
    // A second unpaid invoice for Demo Customer One, so the balance spans two shipments.
    await backend.q("select set_config('request.jwt.claim.sub', $1, false)", [ADMIN_ID])
    const extra = await backend.q("select row_to_json(s) r from public.shipments s where customer_id='cus-demo-1' order by created_at limit 1")
    const base = extra[0].r
    await backend.q('select public.create_shipment($1::uuid,$2::jsonb,$3::jsonb)', [crypto.randomUUID(), JSON.stringify({
      status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
      customerId: 'cus-demo-1', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
      description: 'Second synthetic cargo', weightKg: 8, volumeCbm: 0, pcs: 1, shippingRate: 'USD 10 / KG',
      baseRate: 80, otherCharges: 0, discount: 0, totalAmount: 80, currency: 'USD',
      customerNameSnapshot: 'Demo Customer One', customerPhoneSnapshot: base.customer_phone_snapshot ?? '', customerEmailSnapshot: '',
      pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
      baseCurrency: 'USD', baseAmountUsd: 80, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 80,
      notes: '', createdBy: 'e2e@example.test',
    }), JSON.stringify([{ itemNumber: 1, description: 'Carton', quantity: 1, unit: 'BOX', sortOrder: 0 }])])
    const owed = async () => Number((await backend.q(`select coalesce(sum(greatest(coalesce(s.invoice_amount, s.total_amount) - s.amount_paid, 0)), 0) n
      from public.shipments s where s.customer_id='cus-demo-1' and s.voided_at is null`))[0].n)
    const owedBefore = await owed()
    await page.reload()
    await nav('Customers')
    await page.locator('main table').getByTitle('Open customer profile').filter({ hasText: 'Demo Customer One' }).first().click()
    await page.getByTestId('pay-customer-balance').click()
    const dialog = page.getByRole('dialog', { name: 'Pay customer balance' })
    const invoices = dialog.getByTestId('customer-payment-invoices').locator('li')
    if (await invoices.count() < 2) throw new Error(`only ${await invoices.count()} unpaid invoices listed`)
    await page.waitForTimeout(300)
    await shot(page, '19a-pay-customer-balance')
    await dialog.getByRole('button', { name: /^Record / }).click()
    const result = page.getByTestId('customer-payment-result')
    await result.waitFor({ timeout: 15000 })
    const receipts = (await result.innerText()).match(/KML-RCP-\d{8}-\d{4}/g) ?? []
    if (receipts.length < 2) throw new Error(`receipts shown: ${receipts.join(', ')}`)
    await shot(page, '19b-customer-balance-paid')
    if (owedBefore <= 0 || await owed() !== 0) throw new Error(`owed before ${owedBefore}, after ${await owed()}`)
    await result.getByRole('button', { name: 'View receipts' }).click()
    await page.getByText(/Receipts · /).first().waitFor({ timeout: 20000 })
    await page.getByRole('button', { name: 'Close' }).first().click()
    await page.getByText('Nothing owed').first().waitFor()
  })

  await step('the customer profile combines several unpaid invoices into one invoice and pays it', async () => {
    await backend.q("select set_config('request.jwt.claim.sub', $1, false)", [ADMIN_ID])
    const [{ r: base }] = await backend.q("select row_to_json(s) r from public.shipments s where customer_id='cus-demo-1' order by created_at limit 1")
    for (const [amount, description] of [[120, 'Third synthetic cargo'], [75, 'Fourth synthetic cargo']]) {
      await backend.q('select public.create_shipment($1::uuid,$2::jsonb,$3::jsonb)', [crypto.randomUUID(), JSON.stringify({
        status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
        customerId: 'cus-demo-1', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
        description, weightKg: amount / 10, volumeCbm: 0, pcs: 1, shippingRate: 'USD 10 / KG',
        baseRate: amount, otherCharges: 0, discount: 0, totalAmount: amount, currency: 'USD',
        customerNameSnapshot: 'Demo Customer One', customerPhoneSnapshot: base.customer_phone_snapshot ?? '', customerEmailSnapshot: '',
        pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
        baseCurrency: 'USD', baseAmountUsd: amount, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: amount,
        notes: '', createdBy: 'e2e@example.test',
      }), JSON.stringify([{ itemNumber: 1, description: 'Carton', quantity: 1, unit: 'BOX', sortOrder: 0 }])])
    }
    await page.reload()
    await nav('Customers')
    await page.locator('main table').getByTitle('Open customer profile').filter({ hasText: 'Demo Customer One' }).first().click()
    await page.getByTestId('combine-invoices').click()
    const dialog = page.getByRole('dialog', { name: 'Combine invoices' })
    const listed = dialog.getByTestId('combined-invoice-shipments').locator('li')
    if (await listed.count() !== 2) throw new Error(`${await listed.count()} unpaid invoices listed`)
    await dialog.getByLabel('Note on the invoice').fill('Please pay by bank transfer')
    await page.waitForTimeout(300)
    await shot(page, '20a-combine-invoices')
    await dialog.getByRole('button', { name: /^Create invoice for/ }).click()
    await page.getByText(/Combined Invoice — KML-INV-C-\d{8}-0001/).first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(2500)
    await shot(page, '20b-combined-invoice-pdf')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Download', exact: true }).click()])
    await download.saveAs(path.join(outDir, 'combined-invoice.pdf'))
    if (fs.statSync(path.join(outDir, 'combined-invoice.pdf')).size < 2000) throw new Error('combined invoice PDF is unexpectedly small')
    await page.getByRole('button', { name: 'Close' }).first().click()
    const [saved] = await backend.q("select invoice_number, total_due, cardinality(shipment_ids) n from public.combined_invoices where customer_id='cus-demo-1'")
    if (!saved || Number(saved.total_due) !== 195 || saved.n !== 2) throw new Error(`saved: ${JSON.stringify(saved)}`)
    const list = page.getByTestId('combined-invoices')
    await list.getByText(saved.invoice_number).waitFor()
    await shot(page, '20c-combined-invoices-tab')
    await list.getByRole('button', { name: 'Pay', exact: true }).click()
    const pay = page.getByRole('dialog', { name: `Pay ${saved.invoice_number}` })
    await pay.getByRole('button', { name: /^Record / }).click()
    const result = page.getByTestId('customer-payment-result')
    await result.waitFor({ timeout: 15000 })
    if (((await result.innerText()).match(/KML-RCP-\d{8}-\d{4}/g) ?? []).length !== 2) throw new Error('expected two receipts')
    await shot(page, '20d-combined-invoice-paid')
    await result.getByRole('button', { name: 'Done' }).click()
    await list.getByText('Fully paid').waitFor()
    await page.getByText('Nothing owed').first().waitFor()
  })

  await step('activity log lists who did what', async () => {
    await nav('Activity Log')
    await page.getByText(/by Demo Administrator|No activity found/).first().waitFor({ timeout: 15000 })
    await shot(page, '15-activity-log')
  })

  await step('customer ledger ends at the amount owed and makes a consolidated statement', async () => {
    await nav('Customers')
    await page.locator('main table').getByTitle('Open customer profile').filter({ hasText: 'Demo Customer One' }).first().click()
    await page.getByText('Amount owed').waitFor()
    await page.getByRole('button', { name: 'Consolidated statement', exact: true }).click()
    const ledger = page.getByTestId('customer-ledger')
    await ledger.getByText('Closing balance').first().waitFor()
    const [customer] = await backend.q("select id from public.customers where name = 'Demo Customer One'")
    const owed = await backend.q(`select coalesce(s.invoice_currency, s.currency) as currency,
        sum(coalesce(s.invoice_amount, s.total_amount) - s.amount_paid + coalesce((select sum(c.amount) from public.cargo_extra_charges c
          where c.shipment_id = s.id and c.status = 'ACTIVE' and c.charge_direction = 'billable_to_customer'), 0))::float8 as balance
      from public.shipments s where s.customer_id = $1 and s.voided_at is null group by 1`, [customer.id])
    const text = await ledger.innerText()
    for (const row of owed) {
      const amount = Math.abs(row.balance).toLocaleString('en-US', row.currency === 'TZS' ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      if (!text.includes(amount)) throw new Error(`ledger does not end at ${row.currency} ${amount}`)
    }
    await shot(page, '23a-customer-ledger')
    await ledger.getByRole('button', { name: 'This month' }).click()
    await ledger.getByText('Balance brought forward').first().waitFor()
    const [csv] = await Promise.all([page.waitForEvent('download'), ledger.getByRole('button', { name: 'Export Excel (CSV)' }).click()])
    if (!/Closing balance/.test(fs.readFileSync(await csv.path(), 'utf8'))) throw new Error('ledger CSV has no closing balance')
    await ledger.getByRole('button', { name: 'Consolidated statement (PDF)' }).click()
    await page.getByText(/^Consolidated Statement — /).first().waitFor({ timeout: 15000 })
    const [pdf] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: 'Download', exact: true }).first().click()])
    await pdf.saveAs(path.join(outDir, 'consolidated-statement.pdf'))
    if (fs.readFileSync(path.join(outDir, 'consolidated-statement.pdf')).subarray(0, 5).toString() !== '%PDF-') throw new Error('statement is not a PDF')
    await page.getByRole('button', { name: 'Close' }).click()
    await ledger.getByRole('button', { name: /WhatsApp \/ Email/ }).click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('aside').getByRole('button', { name: 'SW', exact: true }).click()
    await ledger.getByText('Salio la mwisho').first().waitFor()
    await shot(page, '23b-sw-customer-ledger')
    await page.locator('aside').getByRole('button', { name: 'EN', exact: true }).click()
    await nav('Financial Reports')
    await page.locator('main select').first().selectOption('customer-statement')
    await page.getByText('All customers', { exact: true }).waitFor()
    await shot(page, '23c-all-customers-statement')
  })

  await step('accounts open as a T account and take Dr / Cr entries that post both sides', async () => {
    await backend.seed(async () => {
      await backend.q(`insert into public.customers(id,name,company,phone,email,address,city,created_at,updated_at)
        values('cus-juma','JUMA','','+255 700 000 003','',' ','Dar es Salaam',current_date::text,current_date::text)`)
      for (const amount of [1200000, 800000]) {
        await backend.q('select public.create_shipment($1::uuid,$2::jsonb,$3::jsonb)', [crypto.randomUUID(), JSON.stringify({
          status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo', customerId: 'cus-juma',
          origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam', description: 'Synthetic sample cargo', weightKg: 40, volumeCbm: 0, pcs: 1,
          shippingRate: 'USD 10 / KG', baseRate: amount, otherCharges: 0, discount: 0, totalAmount: amount, currency: 'TZS',
          customerNameSnapshot: 'JUMA', customerPhoneSnapshot: '+255 700 000 003', customerEmailSnapshot: '', pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
          baseCurrency: 'USD', baseAmountUsd: amount / 2600, usdToTzsRateUsed: 2600, usdToAedRateUsed: 3.6725, selectedExchangeRate: 2600, exchangeRateDate: new Date().toISOString().slice(0, 10),
          invoiceCurrency: 'TZS', invoiceAmount: amount, notes: '', createdBy: ADMIN_EMAIL,
        }), JSON.stringify([{ itemNumber: 1, description: 'Box', quantity: 1, unit: 'BOX', sortOrder: 0 }])])
      }
      await backend.q("insert into public.exchange_rates(rate_date,base_currency,usd_to_tzs,usd_to_aed,source) values(current_date - 1,'USD',2600,3.6725,'MANUAL') on conflict do nothing").catch(() => {})
    })
    await page.reload()
    await page.locator('.desktop-topbar').waitFor({ timeout: 15000 })
    await nav('Accounts (Dr / Cr)')
    await page.getByPlaceholder('Search accounts…').fill('juma')
    await page.getByText('TZS 2,000,000 Dr').waitFor()
    await shot(page, '24a-accounts')
    await page.getByRole('button', { name: 'JUMA' }).click()
    await page.getByTestId('customer-ledger').getByRole('button', { name: 'T account (Dr / Cr)' }).click()
    const t = page.getByTestId('t-account-TZS')
    await t.getByRole('button', { name: '+ Enter payment (Cr)' }).click()
    const form = page.getByTestId('entry-form-Cr')
    await form.getByLabel('Amount (TZS)').fill('2000001')
    await form.getByRole('button', { name: 'Post entry' }).click()
    await form.getByText('The most this customer owes is TZS 2,000,000.').waitFor()
    await form.getByLabel('Amount (TZS)').fill('200000')
    await page.locator('aside').getByRole('button', { name: 'SW', exact: true }).click()
    await t.scrollIntoViewIfNeeded()
    await shot(page, '24b-sw-t-account-entry')
    await page.locator('aside').getByRole('button', { name: 'EN', exact: true }).click()
    await form.getByRole('button', { name: 'Post entry' }).click()
    await t.getByText('Balance c/d').waitFor()
    if (!/Balance c\/d\s+TZS 1,800,000/.test(await t.getByLabel('Credit side').innerText())) throw new Error('balance carried down is not 1,800,000')
    if (!/Total\s+TZS 2,000,000/.test(await t.getByLabel('Credit side').innerText())) throw new Error('Cr side does not total 2,000,000')
    await t.getByRole('button', { name: '+ Enter charge (Dr)' }).click()
    await page.getByTestId('entry-form-Dr').getByLabel('Amount (TZS)').fill('50000')
    await page.getByTestId('entry-form-Dr').getByLabel('Details').fill('Transport')
    await page.getByTestId('entry-form-Dr').getByRole('button', { name: 'Post entry' }).click()
    await t.getByText('TZS 1,850,000').first().waitFor()
    await page.locator('aside').getByRole('button', { name: 'SW', exact: true }).click()
    await page.waitForTimeout(3500) // let the messages close
    await t.scrollIntoViewIfNeeded()
    await shot(page, '24c-sw-t-account-paid')
    await page.locator('aside').getByRole('button', { name: 'EN', exact: true }).click()
    const [paid] = await backend.q("select sum(amount)::float8 as total, count(p.accounting_journal_entry_id)::int as posted from public.payment_records p join public.shipments s on s.id = p.shipment_id where s.customer_id = 'cus-juma'")
    if (paid.total !== 200000 || paid.posted !== 1) throw new Error(`payment not saved once: ${JSON.stringify(paid)}`)

    await page.getByRole('button', { name: '← All accounts' }).click()
    await page.getByRole('button', { name: 'Company accounts' }).click()
    await page.getByRole('button', { name: /1000.*Cash/ }).click()
    const cash = page.getByTestId('book-account')
    await cash.getByText('JUMA').first().waitFor()
    await cash.getByRole('button', { name: '+ Enter on Cr side' }).click()
    await cash.getByLabel('Amount (TZS)').fill('30000')
    await cash.getByLabel('Details').fill('Synthetic fuel')
    await cash.getByRole('button', { name: 'Post entry' }).click()
    await cash.getByText('Choose the account on the other side.').waitFor()
    await cash.getByLabel('Account to debit').selectOption('5030')
    await cash.getByRole('button', { name: 'Post entry' }).click()
    await cash.getByLabel('Credit side').getByRole('listitem').filter({ hasText: 'Fuel Expense' }).waitFor()
    await page.locator('aside').getByRole('button', { name: 'SW', exact: true }).click()
    await page.waitForTimeout(3500)
    await shot(page, '24d-sw-cash-account')
    await page.locator('aside').getByRole('button', { name: 'EN', exact: true }).click()
    await page.getByRole('group', { name: 'How to show the account' }).getByRole('button', { name: 'List', exact: true }).click()
    await cash.getByRole('columnheader', { name: 'Other account' }).waitFor()
    await nav('Expenses')
    await page.getByText('Synthetic fuel').first().waitFor()
  })

  await step('Kiswahili switch translates every screen and English comes back', async () => {
    const seen = new Set()
    const collect = async () => {
      const texts = await page.evaluate(() => {
        const out = []
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.nodeValue.trim()
          if (text && /[A-Za-z]{3}/.test(text) && node.parentElement?.offsetParent !== null) out.push(text)
        }
        for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) for (const name of ['placeholder', 'title', 'aria-label']) { const v = el.getAttribute(name); if (v && /[A-Za-z]{3}/.test(v)) out.push(`@${name}: ${v}`) }
        return out
      })
      texts.forEach(text => seen.add(text))
    }
    await page.locator('aside').getByRole('button', { name: 'SW', exact: true }).click()
    await (await navItem('Mizigo')).waitFor()
    const screens = [['Dashibodi', 'dashboard'], ['Mizigo', 'shipments'], ['Wateja', 'customers'], ['Orodha za Upakiaji', 'packing'], ['Ghala', 'storage'], ['Malipo', 'payments'], ['Matumizi', 'expenses'], ['Ripoti za Fedha', 'reports'], ['Ripoti za Uendeshaji', 'operations-reports'], ['Usimamizi wa Wafanyakazi', 'staff'], ['Mipangilio ya Kampuni', 'settings']]
    for (const [label, name] of screens) {
      await nav(label)
      await page.waitForTimeout(100)
      await collect()
      await shot(page, `21-sw-${name}`)
    }
    await nav('Mizigo')
    await page.getByText(/KML-SHP-\d{8}-0001/).first().click()
    await page.getByRole('button', { name: 'Hariri Mzigo' }).waitFor()
    await page.waitForTimeout(500)
    await collect()
    await shot(page, '21-sw-shipment-detail')
    fs.writeFileSync(path.join(outDir, 'sw-visible-text.txt'), [...seen].sort().join('\n'))
    await page.locator('aside').getByRole('button', { name: 'EN', exact: true }).click()
    await page.getByRole('button', { name: 'Edit Shipment' }).waitFor()
    await (await navItem('Shipments')).waitFor()
    const leftover = await page.locator('aside').innerText()
    if (/Mizigo|Wateja|Malipo/.test(leftover)) throw new Error('Kiswahili text left after switching back to English')
  })

  await step('collapsed sidebar shows the logo mark', async () => {
    await page.getByRole('button', { name: 'Collapse navigation' }).click()
    await page.waitForTimeout(400)
    await shot(page, '12-sidebar-collapsed')
    await page.getByRole('button', { name: 'Expand navigation' }).click()
  })

  for (const [name, viewport] of [['tablet', { width: 834, height: 1112 }], ['mobile', { width: 390, height: 844 }]]) {
    await step(`${name} layout has no horizontal overflow`, async () => {
      await page.setViewportSize(viewport)
      await nav('Dashboard').catch(async () => {
        await page.getByRole('button', { name: 'Open navigation' }).click()
        await page.locator('aside').getByRole('button', { name: 'Dashboard', exact: true }).click()
      })
      await page.waitForTimeout(600)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await shot(page, `13-dashboard-${name}`)
      if (overflow > 1) throw new Error(`overflow ${overflow}px`)
    })
  }

  await step('shipment quick views fit on a phone', async () => {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await nav('Shipments')
    await page.getByRole('group', { name: 'Choose which shipments to view' }).getByRole('button', { name: /^Arrived/ }).click()
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await shot(page, '13-shipments-mobile')
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
  })

  await step('operations reports fit on a phone', async () => {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await nav('Operations Reports')
    await page.getByLabel('Choose report').selectOption('movement')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await shot(page, '22d-operations-mobile')
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
  })

  await step('a T account fits on a phone', async () => {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await nav('Accounts (Dr / Cr)')
    await page.getByPlaceholder('Search accounts…').fill('juma')
    await page.getByRole('button', { name: 'JUMA' }).click()
    await page.getByRole('button', { name: 'T account (Dr / Cr)' }).click()
    await page.getByRole('button', { name: '+ Enter payment (Cr)' }).click()
    await page.getByTestId('t-account-TZS').scrollIntoViewIfNeeded()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await page.getByTestId('t-account-TZS').screenshot({ path: path.join(outDir, '24e-t-account-mobile.png') })
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
  })

  await step('mobile navigation drawer opens', async () => {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await page.waitForTimeout(400)
    await shot(page, '14-mobile-nav')
    await page.getByRole('button', { name: 'Close navigation', exact: true }).click()
  })

  await step('ChatGPT and Claude can be allowed, used and disconnected', async () => {
    const { page: ai } = await newPage({ width: 1280, height: 900 })
    await ai.route('https://claude.ai/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: 'back in Claude' }))
    await ai.goto(`http://localhost:${PORT}/oauth/consent?authorization_id=demo-claude`)
    await ai.fill('#login-identifier', ADMIN_EMAIL)
    await ai.fill('#login-password', 'Demo-Passw0rd!')
    await ai.click('button[type=submit]')
    await ai.getByRole('heading', { name: 'Let Claude work in this app?' }).waitFor()
    await ai.getByRole('button', { name: 'Allow', exact: true }).waitFor()
    await shot(ai, '25a-claude-consent')
    await ai.getByRole('button', { name: 'Allow', exact: true }).click()
    await ai.waitForURL('https://claude.ai/api/mcp/auth_callback?code=demo-code')

    await ai.route('https://chatgpt.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: 'back in ChatGPT' }))
    await ai.goto(`http://localhost:${PORT}/oauth/consent?authorization_id=demo-chatgpt`)
    await ai.getByRole('heading', { name: 'Let ChatGPT work in this app?' }).waitFor()
    await shot(ai, '25a-chatgpt-consent')
    await ai.getByRole('button', { name: 'Allow', exact: true }).click()
    await ai.waitForURL('https://chatgpt.com/connector/oauth/demo_1?code=demo-code')

    await ai.goto(`http://localhost:${PORT}/oauth/consent?authorization_id=demo-other`)
    await ai.getByText('This request did not come from ChatGPT or Claude').waitFor()
    if (await ai.getByRole('button', { name: 'Allow', exact: true }).count()) throw new Error('a look-alike address could be allowed')
    await ai.goto(`http://localhost:${PORT}/oauth/consent?authorization_id=gone`)
    await ai.getByText('This request is not valid or has expired').waitFor()

    await backend.seed(() => backend.q(`select public.save_through_assistant(gen_random_uuid(), 'record_expense', E'Expense: TZS 80,000\nCategory: Fuel\nFor: Mafuta ya gari\nPaid by: Cash (from Cash)',
      '{"date":"2026-12-01","category":"Fuel","description":"Mafuta ya gari","amount":80,"currency":"USD","method":"Cash","expenseAccount":"5030","account":"1000"}')`))
    await ai.goto(`http://localhost:${PORT}/`)
    await ai.locator('aside').getByRole('button', { name: 'Administration' }).click()
    await ai.locator('aside').getByRole('button', { name: 'Work with AI', exact: true }).click()
    await ai.getByText('Expense recorded').waitFor()
    await ai.getByText('/functions/v1/ai-assistant').waitFor()
    await shot(ai, '25b-ai-access')
    await ai.getByRole('link', { name: 'Open Plugins in ChatGPT' }).waitFor()
    await ai.locator('.app-content').getByRole('button', { name: 'Claude', exact: true }).click()
    await ai.getByRole('link', { name: 'Open Connectors in Claude' }).waitFor()
    const disconnect = ai.locator('.app-content').getByRole('button', { name: 'Disconnect' })
    if (await disconnect.count() !== 2) throw new Error('both connections should be listed')
    await disconnect.first().click()
    await ai.waitForFunction(() => [...document.querySelectorAll('.app-content button')].filter(b => b.textContent === 'Disconnect' && !b.disabled).length === 1)
    await disconnect.click()
    await ai.getByText('Nothing is connected to your account.').waitFor()
    await ai.locator('.app-content').getByRole('button', { name: 'ChatGPT', exact: true }).click()
    await ai.setViewportSize({ width: 390, height: 844 })
    const overflow = await ai.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
    await ai.locator('.mobile-topbar').getByRole('button', { name: 'SW', exact: true }).click()
    await ai.getByRole('heading', { name: 'Unataka kuunganisha ipi?' }).waitFor()
    await ai.waitForTimeout(600)
    await shot(ai, '25c-sw-ai-access-phone')
    await ai.context().close()
  })

  await step('documents, payment photos and advances from ChatGPT or Claude open in the app', async () => {
    const { page: desk } = await newPage({ width: 1280, height: 900 })
    await desk.goto(`http://localhost:${PORT}/`)
    await desk.fill('#login-identifier', ADMIN_EMAIL)
    await desk.fill('#login-password', 'Demo-Passw0rd!')
    await desk.click('button[type=submit]')
    await desk.locator('aside').waitFor()
    // A new customer with one USD invoice of 100, paid partly in TZS, and an advance of USD 30.
    const made = await backend.seed(async () => {
      const [customer] = await backend.q(`insert into public.customers (id, name, company, phone, email, address, city, created_at, updated_at) values (gen_random_uuid(), 'Demo Advance', 'Demo Advance', '+255 700 000 008', '', '', '', current_date::text, current_date::text) returning id`)
      const shipment = { status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo', customerId: customer.id, origin: 'Dubai', destination: 'Tanzania', destinationCity: 'Mwanza', description: 'Demo boxes', weightKg: 10, volumeCbm: 0, pcs: 2,
        shippingRate: 'USD 10 / KG', baseRate: 100, otherCharges: 0, discount: 0, totalAmount: 100, currency: 'USD', customerNameSnapshot: 'Demo Advance', customerPhoneSnapshot: '', customerEmailSnapshot: '', pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
        baseAmountUsd: 100, usdToTzsRateUsed: 2600, usdToAedRateUsed: 3.6725, selectedExchangeRate: 1, exchangeRateDate: null, invoiceCurrency: 'USD', invoiceAmount: 100, createdBy: ADMIN_EMAIL }
      const [cargo] = await backend.q(`select public.create_shipment(gen_random_uuid(), $1::jsonb, '[{"itemNumber":1,"description":"Demo boxes","quantity":2,"unit":"BOX","sortOrder":0,"chargeBasis":"MEASUREMENT"}]', true) as r`, [JSON.stringify(shipment)])
      const [paid] = await backend.q(`select public.receive_payment($1, null, 'USD', 104000, 'TZS', 2600, false, 'M-Pesa', current_date, null, gen_random_uuid()) as r`, [customer.id])
      const [advance] = await backend.q(`select public.receive_payment($1, array['none'], 'USD', 30, 'USD', null, true, 'Cash', current_date, null, gen_random_uuid()) as r`, [customer.id])
      const [joint] = await backend.q(`select public.create_combined_invoice($1, 'USD', null, current_date, null, null, gen_random_uuid()) as r`, [customer.id])
      const links = {}
      for (const [name, kind, id] of [['invoice', 'INVOICE', cargo.r.shipment.id], ['grn', 'GRN', cargo.r.shipment.id], ['receipt', 'RECEIPT', paid.r.allocations[0].payment.id], ['advance', 'RECEIPT', advance.r.advance.id], ['combined', 'COMBINED_INVOICE', joint.r.id], ['statement', 'STATEMENT', customer.id]]) {
        links[name] = (await backend.q('select public.create_live_document_share($1, $2) as r', [kind, id]))[0].r.token
      }
      return { links, receipt: paid.r.allocations[0].payment.receipt_number }
    })
    const { context: guest, page: visitor } = await newPage({ width: 390, height: 844 })
    for (const [name, token] of Object.entries(made.links)) {
      await visitor.goto(`http://localhost:${PORT}/?document=${token}`)
      const [download] = await Promise.all([visitor.waitForEvent('download'), visitor.getByRole('link', { name: 'Download PDF' }).click()])
      const file = path.join(outDir, `ai-${name}.pdf`)
      await download.saveAs(file)
      if (fs.statSync(file).size < 2000 || !fs.readFileSync(file).subarray(0, 4).equals(Buffer.from('%PDF'))) throw new Error(`${name} is not a PDF`)
    }
    await guest.close()

    await desk.setViewportSize({ width: 390, height: 844 })
    await desk.goto(`http://localhost:${PORT}/?attach=${made.receipt}`)
    await desk.getByRole('heading', { name: 'Attach a payment photo' }).waitFor()
    await desk.getByTestId('payment-receipt-input').setInputFiles({ name: 'slip.jpg', mimeType: 'image/jpeg', buffer: jpg })
    await shot(desk, '26a-attach-photo-phone')
    await desk.getByRole('button', { name: 'Save photo' }).click()
    await desk.getByText('The photo is saved.').waitFor()
    const [stored] = await backend.q(`select count(*)::int as n from public.payment_attachments a join public.payment_records p on p.id = a.payment_id where p.receipt_number = $1`, [made.receipt])
    if (stored.n !== 1) throw new Error('photo not linked to the payment')

    await desk.setViewportSize({ width: 1280, height: 900 })
    await desk.goto(`http://localhost:${PORT}/`)
    await desk.locator('aside').getByRole('button', { name: 'Sales' }).click()
    await desk.locator('aside').getByRole('button', { name: 'Customers', exact: true }).click()
    await desk.locator('main').getByRole('button', { name: 'Demo Advance' }).first().click()
    const advances = desk.getByTestId('customer-advances')
    await advances.getByText('$ 30.00').waitFor()
    await shot(desk, '26b-customer-advance')
    await advances.getByRole('button', { name: 'Use advance' }).click()
    await desk.getByRole('alertdialog').getByRole('button', { name: 'Use advance' }).click()
    await desk.getByText('Advance used on unpaid invoices.').waitFor()
    await advances.waitFor({ state: 'detached' })
    const [left] = await backend.q(`select amount_paid::numeric as paid from public.shipments where customer_name_snapshot = 'Demo Advance'`)
    if (Number(left.paid) !== 70) throw new Error(`paid ${left.paid}`)
    await desk.locator('aside').getByRole('button', { name: 'Finance' }).click()
    await desk.locator('aside').getByRole('button', { name: 'Payments', exact: true }).click()
    await desk.getByText('Advance payment').first().waitFor()
    await shot(desk, '26c-payments-advance')
    await desk.context().close()
  })

  const { page: loginMobile } = await newPage({ width: 390, height: 844 })
  await step('login page fits a phone screen', async () => {
    await loginMobile.goto(`http://localhost:${PORT}/`)
    await loginMobile.getByRole('heading', { name: 'Welcome Back' }).waitFor()
    await loginMobile.waitForTimeout(1800)
    await loginMobile.screenshot({ path: path.join(outDir, '15-login-mobile.png'), fullPage: true })
    const overflow = await loginMobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
  })
  await step('login page can be switched to Kiswahili and remembers it', async () => {
    await loginMobile.getByRole('button', { name: 'SW', exact: true }).click()
    await loginMobile.getByRole('heading', { name: 'Karibu Tena' }).waitFor()
    await loginMobile.reload()
    await loginMobile.getByRole('heading', { name: 'Karibu Tena' }).waitFor()
    await loginMobile.waitForTimeout(1800)
    await loginMobile.screenshot({ path: path.join(outDir, '21-sw-login-mobile.png'), fullPage: true })
    const overflow = await loginMobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) throw new Error(`overflow ${overflow}px`)
  })
} finally {
  await browser.close()
  server.kill()
  await backend.close()
  fs.rmSync(path.join(root, 'dist-e2e'), { recursive: true, force: true })
}

// The 401 comes from the deliberate wrong-password check.
const relevantErrors = consoleErrors.filter(e => !/fonts\.googleapis|favicon|Failed to load resource.*(404|401|410)/.test(e))
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ results, consoleErrors: relevantErrors }, null, 2))
const cspViolations = relevantErrors.filter(e => /Content Security Policy/i.test(e))
record('no Content-Security-Policy violations', cspViolations.length === 0, cspViolations[0] ?? '')
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed; ${relevantErrors.length} console errors`)
if (relevantErrors.length) console.log(relevantErrors.slice(0, 10).join('\n'))
process.exitCode = failed.length ? 1 : 0
