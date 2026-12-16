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
import { createBackend, ADMIN_EMAIL } from './localBackend.mjs'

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
const step = async (name, fn) => { try { await fn(); record(name, true) } catch (error) { record(name, false, error.message.split('\n')[0]); try { await pageRef?.keyboard.press('Escape'); await pageRef?.screenshot({ path: path.join(outDir, `fail-${results.length}.png`) }) } catch {} } }
let pageRef

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', error => consoleErrors.push(error.message))
  await page.route(`${BACKEND}/**`, async route => {
    const req = route.request()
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

  const nav = async label => { await page.locator('aside').getByRole('button', { name: label, exact: true }).click(); await page.waitForTimeout(600) }

  await step('shipments list shows server-assigned KML-SHP numbers', async () => {
    await nav('Shipments')
    await page.getByText(/KML-SHP-\d{8}-0001/).first().waitFor()
    await shot(page, '03-shipments')
  })

  await step('shipment detail opens with items and payment', async () => {
    await page.getByText(/KML-SHP-\d{8}-0001/).first().click()
    await page.waitForTimeout(800)
    await page.getByText(/KML-INV-\d{8}-0001|KML-RCP-\d{8}-0001/).first().waitFor()
    await shot(page, '04-shipment-detail')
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

  await step('dashboard shows money owed and collected, per currency', async () => {
    await nav('Dashboard')
    await page.getByText('Owed by customers').waitFor()
    const text = await page.locator('main').innerText()
    if (!/Collected today/.test(text) || !/Unpaid Shipments/.test(text)) throw new Error('money cards missing')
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

  await step('activity log lists who did what', async () => {
    await nav('Activity Log')
    await page.getByText(/by Demo Administrator|No activity found/).first().waitFor({ timeout: 15000 })
    await shot(page, '15-activity-log')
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

  await step('mobile navigation drawer opens', async () => {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await page.waitForTimeout(400)
    await shot(page, '14-mobile-nav')
    await page.getByRole('button', { name: 'Close navigation', exact: true }).click()
  })

  const { page: loginMobile } = await newPage({ width: 390, height: 844 })
  await step('login page fits a phone screen', async () => {
    await loginMobile.goto(`http://localhost:${PORT}/`)
    await loginMobile.getByRole('heading', { name: 'Welcome Back' }).waitFor()
    await loginMobile.screenshot({ path: path.join(outDir, '15-login-mobile.png'), fullPage: true })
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
const relevantErrors = consoleErrors.filter(e => !/fonts\.googleapis|favicon|Failed to load resource.*(404|401)/.test(e))
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ results, consoleErrors: relevantErrors }, null, 2))
const cspViolations = relevantErrors.filter(e => /Content Security Policy/i.test(e))
record('no Content-Security-Policy violations', cspViolations.length === 0, cspViolations[0] ?? '')
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed; ${relevantErrors.length} console errors`)
if (relevantErrors.length) console.log(relevantErrors.slice(0, 10).join('\n'))
process.exitCode = failed.length ? 1 : 0
