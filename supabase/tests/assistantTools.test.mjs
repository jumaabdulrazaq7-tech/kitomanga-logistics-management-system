import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createBackend, ADMIN_ID } from '../../scripts/e2e/localBackend.mjs'
import { balanceSheet, cashFlow, convertDatasetToCurrency, incomeStatement } from '../../src/lib/accounting.ts'
import { handleMcpMessage, TOOLS } from '../functions/_shared/assistant-tools.ts'

// 20261229200000_assistant_entries and the ai-assistant tools, run against the real
// migrations through supabase-js. All data is synthetic.
const backend = await createBackend()
const url = 'https://kml-backend.test'
let failNext = null // 'before' = the request is lost; 'after' = saved, but the answer is lost
const db = createClient(url, 'test-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (input, init = {}) => {
    const saving = String(input).includes('/rpc/save_through_assistant')
    if (String(input).includes('/storage/v1/')) {
      const stored = await backend.handleBinary(init.method ?? 'GET', String(input), Object.fromEntries(new Headers(init.headers)), Buffer.from(init.body))
      return new Response(JSON.stringify(stored.json), { status: stored.status, headers: { 'content-type': 'application/json' } })
    }
    if (saving && failNext === 'before') { failNext = null; throw new TypeError('fetch failed') }
    const answer = await backend.handle(init.method ?? 'GET', String(input), Object.fromEntries(new Headers(init.headers)), init.body)
    if (saving && failNext === 'after') { failNext = null; throw new TypeError('fetch failed') }
    return new Response(answer.body === null && answer.status === 204 ? null : JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
  } },
})
const context = { db, userId: ADMIN_ID, secret: 'test-secret', appUrl: 'https://app.example.test' }
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const rpc = (method, params, ctx = context) => handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, ctx)
const call = async (name, args = {}, ctx = context) => {
  const { result } = await rpc('tools/call', { name, arguments: args }, ctx)
  return { text: result.content[0].text, isError: result.isError }
}
const read = async (name, args) => { const answer = await call(name, args); assert.equal(answer.isError, false, answer.text); return JSON.parse(answer.text) }
const codeIn = text => /confirmation_code: (\S+)/.exec(text)?.[1]
const preview = async (name, args) => {
  const answer = await call(name, args)
  assert.equal(answer.isError, false, answer.text)
  assert.match(answer.text, /^PREVIEW. Nothing has been saved yet/)
  return { text: answer.text, code: codeIn(answer.text) }
}
const save = async (name, args) => {
  const { code, text } = await preview(name, args)
  const answer = await call(name, { ...args, confirmation_code: code })
  assert.equal(answer.isError, false, answer.text)
  assert.match(answer.text, /^SAVED/)
  return { text: answer.text, code, preview: text }
}
const refused = async (name, args, pattern, ctx) => { const answer = await call(name, args, ctx); assert.equal(answer.isError, true, answer.text); assert.match(answer.text, pattern) }
const one = async (query, params) => (await backend.q(query, params))[0]
const count = async table => (await one(`select count(*)::int as n from public.${table}`)).n

try {
  // ---- protocol ----
  const hello = (await rpc('initialize', { protocolVersion: '2025-06-18' })).result
  assert.equal(hello.protocolVersion, '2025-06-18')
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25')
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, context), null)
  assert.equal((await rpc('nope')).error.code, -32601)
  assert.equal((await rpc('tools/call', { name: 'drop_table' })).error.code, -32602)
  assert.equal((await handleMcpMessage([], context)).error.code, -32600)
  const { tools } = (await rpc('tools/list')).result
  assert.equal(tools.length, TOOLS.length)
  for (const tool of tools) {
    const direct = ['get_document', 'attach_payment_photo'].includes(tool.name)
    assert.equal('confirmation_code' in tool.inputSchema.properties, !tool.annotations.readOnlyHint && !direct, tool.name)
    assert.deepEqual(tool._meta?.['openai/fileParams'], tool.inputSchema.properties.photo ? ['photo'] : undefined, tool.name)
    for (const name of tool.inputSchema.required ?? []) assert.ok(tool.inputSchema.properties[name], `${tool.name}.${name}`)
  }
  // Deleting and voiding shipments stays in the app.
  assert.ok(!tools.some(tool => /delete|void|staff/.test(tool.name)))
  pass('the server lists its tools; every one that saves needs a confirmation code')

  // ---- reading ----
  const found = await read('find_customers', { query: 'demo customer one' })
  assert.equal(found.found, 1)
  assert.deepEqual(found.customers[0].owes, { USD: 270 })
  assert.equal((await read('find_customers', { query: '0700 000 002' })).customers[0].name, 'Demo Customer Two')
  assert.equal((await read('find_customers', { owing_only: true })).found, 2)
  const [first, second] = (await read('find_shipments', {})).shipments.sort((a, b) => a.shipment.localeCompare(b.shipment))
  assert.equal((await read('get_customer', { customer: 'Demo Customer One' })).unpaid_invoices[0].balance, 270)
  assert.equal((await read('get_shipment', { shipment: first.invoice })).payments.length, 1)
  assert.equal((await read('get_rates_and_options')).exchange_rate.usd_to_tzs, 2600)
  await refused('get_customer', { customer: 'demo' }, /2 customers match/)
  await refused('get_shipment', { shipment: 'KML-SHP-1' }, /No shipment matches/)
  pass('customers, shipments, balances and rates can be looked up; unclear names are not guessed')

  // ---- payment on one shipment ----
  const pay = { shipment: first.shipment, amount: 100, currency: 'USD', method: 'cash' }
  const before = await count('payment_records')
  const shown = await preview('record_payment', pay)
  assert.match(shown.text, /Payment received: USD 100\n.*\n.*\nMethod: Cash \(into Cash\)/)
  assert.match(shown.text, /Balance: USD 270 -> USD 170/)
  assert.equal(await count('payment_records'), before)
  await refused('record_payment', { ...pay, amount: 120, confirmation_code: shown.code }, /not for these details/)
  await refused('record_payment', { ...pay, confirmation_code: 'yes' }, /not for these details/)
  await refused('record_payment', { ...pay, confirmation_code: shown.code }, /expired/, { ...context, now: () => Date.now() + 31 * 60_000 })
  assert.equal(await count('payment_records'), before)
  pass('a preview saves nothing, and a code works only for the same details and half hour')

  const paid = await call('record_payment', { ...pay, confirmation_code: shown.code })
  assert.match(paid.text, /^SAVED\.\nPayment USD 100 recorded, receipt KML-RCP-\d{8}-\d{4}\. Left on invoice .*: USD 170\.\nTo add a photo of the payment, open: https:\/\/app\.example\.test\/\?attach=KML-RCP-\d{8}-\d{4}$/)
  const again = await call('record_payment', { ...pay, confirmation_code: shown.code })
  assert.match(again.text, /^Already saved earlier/)
  assert.equal(await count('payment_records'), before + 1)
  assert.equal((await one('select a.code from public.payment_records p join public.accounting_accounts a on a.id = p.receiving_account_id order by p.created_at desc limit 1')).code, '1000')
  pass('a confirmed payment is saved once with a receipt, even when confirmed twice')

  // ---- lost connections ----
  const lost = await preview('record_payment', { ...pay, amount: 20 })
  failNext = 'after'
  await refused('record_payment', { ...pay, amount: 20, confirmation_code: lost.code }, /did not answer/)
  assert.match((await call('record_payment', { ...pay, amount: 20, confirmation_code: lost.code })).text, /^Already saved earlier/)
  assert.equal(await count('payment_records'), before + 2)
  const never = await preview('record_payment', { ...pay, amount: 10 })
  failNext = 'before'
  await refused('record_payment', { ...pay, amount: 10, confirmation_code: never.code }, /did not answer/)
  assert.match((await call('record_payment', { ...pay, amount: 10, confirmation_code: never.code })).text, /^SAVED/)
  assert.equal(await count('payment_records'), before + 3)
  pass('after a lost connection the same code finishes the entry without doubling it')

  const stale = await preview('record_payment', { ...pay, amount: 5 })
  await save('record_payment', { ...pay, amount: 40 })
  const changed = await call('record_payment', { ...pay, amount: 5, confirmation_code: stale.code })
  assert.match(changed.text, /something changed since the preview/)
  assert.match(changed.text, /Balance: USD 100 -> USD 95/)
  assert.equal(await count('payment_records'), before + 4)
  pass('if the balance moved after the preview, a new preview is shown instead')

  await refused('record_payment', { ...pay, amount: 101 }, /only has USD 100 left/)
  await refused('record_payment', { ...pay, method: 'Bitcoin' }, /must be one of/)
  await refused('record_payment', { ...pay, date: '2999-01-01' }, /future/)
  await refused('record_payment', { ...pay, date: '2026-02-30' }, /real date/)
  await refused('record_payment', { ...pay, amount: '100' }, /must be a number/)
  await refused('record_payment', { ...pay, customer: 'Demo Customer One' }, /not both/)
  await refused('record_payment', { ...pay, extra: 1 }, /Unknown detail/)
  await refused('record_payment', { shipment: first.shipment }, /Missing: amount, currency/)
  await refused('record_payment', { ...pay, method: undefined }, /Missing: method/)
  pass('wrong amounts, currencies, dates and methods are refused with a reason')

  // ---- customer, shipment, charges, customer-wide payment ----
  const person = { name: 'Neema Mfano', phone: '+255 700 000 003', city: 'Mwanza' }
  assert.match((await save('add_customer', person)).text, /registered as KML-CUS-\d+/)
  assert.match((await preview('add_customer', { name: 'Another', phone: '0700000003' })).text, /Warning: there is already a customer/)
  await save('update_customer', { customer: 'Neema Mfano', city: 'Arusha' })
  assert.equal((await one(`select city from public.customers where name = 'Neema Mfano'`)).city, 'Arusha')
  await refused('update_customer', { customer: 'Neema Mfano', city: 'Arusha' }, /Nothing to change/)
  pass('customers can be added and edited, with a warning about duplicates')

  const air = { customer: 'Neema Mfano', method: 'Air Cargo', destination_city: 'mwanza', weight_kg: 12.5, invoice_currency: 'TZS',
    items: [{ description: 'Nguo', quantity: 3, unit: 'bag' }, { description: 'Simu', quantity: 2, price_per_piece: 15 }], charges: [{ name: 'Transport', amount: 10, currency: 'USD' }] }
  const made = await save('create_shipment', air)
  // 12.5 kg x 10 + 2 x 15 = USD 155 x 2600 = TZS 403,000; transport USD 10 = TZS 26,000.
  assert.match(made.preview, /Cargo amount: TZS 403,000\nCharge: Transport TZS 26,000 \(Entered as USD 10\)\nInvoice total: TZS 429,000/)
  const [cargo] = (await read('find_shipments', { customer: 'Neema Mfano' })).shipments
  assert.equal(cargo.total_due, 429000)
  assert.equal((await read('get_shipment', { shipment: cargo.shipment })).items.length, 2)
  const shipmentCount = await count('shipments')
  await call('create_shipment', { ...air, confirmation_code: made.code })
  assert.equal(await count('shipments'), shipmentCount)
  const sea = await save('create_shipment', { customer: 'Neema Mfano', method: 'Sea Cargo', destination_city: 'Mwanza', volume_cbm: 1.5, weight_kg: 200, invoice_currency: 'TZS', items: [{ description: 'Viti', quantity: 10 }], special_rate_usd: 280, special_rate_reason: 'Agreed with the CEO' })
  assert.match(sea.preview, /special rate; normal is USD 300/)
  assert.match(sea.text, /TZS 1,092,000/)
  await refused('create_shipment', { ...air, weight_kg: undefined }, /total weight in kg/)
  await refused('create_shipment', { ...air, destination_city: 'London' }, /must be one of/)
  await refused('create_shipment', { ...air, special_rate_usd: 5 }, /reason for the special rate/)
  pass('shipments get the same amounts as in the app, by kg, by CBM, per piece and with charges')

  const more = await save('add_invoice_charges', { shipment: cargo.shipment, charges: [{ name: 'Clearing', amount: 1000, currency: 'TZS' }, { name: 'Packing', amount: 2, currency: 'USD' }] })
  assert.match(more.preview, /Invoice total: TZS 429,000 -> TZS 435,200/)
  const all = await save('record_payment', { customer: 'Neema Mfano', amount: 500000, currency: 'TZS', method: 'M-Pesa' })
  assert.match(all.text, /receipt\(s\) KML-RCP-\S+, KML-RCP-\S+\. Still owes TZS 1,027,200/)
  assert.deepEqual((await read('get_customer', { customer: 'Neema Mfano' })).owes, { TZS: 1027200 })
  await refused('record_payment', { customer: 'Neema Mfano', amount: 9e6, currency: 'TZS', method: 'Cash' }, /only owes TZS 1,027,200/)
  pass('charges raise the invoice, and one payment covers several invoices oldest first')

  // ---- books ----
  const spent = { category: 'Fuel', description: 'Mafuta ya gari', amount: 50000, currency: 'TZS', method: 'Cash' }
  await save('record_expense', spent)
  assert.equal((await one(`select a.code from public.expenses e join public.accounting_accounts a on a.id = e.expense_account_id where e.description = 'Mafuta ya gari'`)).code, '5030')
  const capital = await save('post_account_entry', { debit_account: 'Bank', credit_account: '3000', amount: 200, currency: 'USD', details: 'Mtaji' })
  assert.match(capital.preview, /Dr 1010 Bank\nCr 3000 Owner's Capital/)
  await refused('post_account_entry', { debit_account: 'Bank', credit_account: 'Accounts Receivable', amount: 1, currency: 'USD', details: 'x' }, /takes no direct entries/)
  const trial = await one('select sum(debit)::numeric(18,2)::text as debit, sum(credit)::numeric(18,2)::text as credit from public.accounting_trial_balance')
  assert.equal(trial.debit, trial.credit)
  const list = await read('list_entries', { kind: 'expenses' })
  assert.deepEqual(list.posted_totals, { TZS: 50000 })
  assert.ok((await read('list_entries', { kind: 'payments' })).entries.every(row => row.shipment && row.receipt_number))
  pass('expenses and Dr / Cr entries post, and the books balance')

  // ---- status and rates ----
  await refused('update_shipment_status', { shipments: [cargo.shipment], status: 'ARRIVED' }, /reason/)
  const pair = [cargo.shipment, second.shipment]
  await save('update_shipment_status', { shipments: pair, status: 'IN_CUSTOMS', reason: 'Entered late' })
  await save('update_shipment_status', { shipments: pair, status: 'ARRIVED', location: 'Dar es Salaam' })
  assert.equal((await one('select status from public.shipments where tracking_number = $1', [second.shipment])).status, 'ARRIVED')
  await refused('update_shipment_status', { shipments: pair, status: 'DELIVERED' }, /who received/)
  assert.match((await preview('update_shipment_status', { shipments: [second.shipment], status: 'DELIVERED', recipient_name: 'Juma' })).text, /Warning: .* still has USD 150 unpaid/)
  // Packed needs a box; nothing may change for either shipment.
  const packed = { shipments: pair, status: 'PACKED', reason: 'Test' }
  await refused('update_shipment_status', { ...packed, confirmation_code: (await preview('update_shipment_status', packed)).code }, /Packing List box/)
  assert.equal((await one('select status from public.shipments where tracking_number = $1', [cargo.shipment])).status, 'ARRIVED')
  pass('several shipments change status together, or none do')

  const rate = await save('set_exchange_rate', { usd_to_tzs: 2650 })
  assert.match(rate.preview, /1 USD = AED 3.6725\nReplaces: TZS 2600/)
  assert.equal((await read('get_rates_and_options')).exchange_rate.usd_to_tzs, 2650)
  assert.match((await preview('set_exchange_rate', { usd_to_tzs: 265 })).text, /Warning: this is 90% away/)
  pass('the exchange rate can be set, with a warning when it looks wrong')

  // ---- corrections ----
  const fix = { shipment: cargo.shipment, reason: 'Weighed again' }
  const wide = await save('correct_shipment', { ...fix, weight_kg: 14.5, change_items: [{ item: 'simu', quantity: 3 }, { item: 'Nguo', description: 'Nguo za watoto' }], add_items: [{ description: 'Viatu', quantity: 4, price_per_piece: 5 }], shipment_date: '2026-12-01' })
  // (14.5 kg x 10 + 3 x 15 + 4 x 5) = USD 210 x 2600 = TZS 546,000, before 403,000; other charges 32,200.
  assert.match(wide.preview, /Weight \(kg\): 12.5 -> 14.5/)
  assert.match(wide.preview, /Item: 2 PCS Simu at USD 15 each -> 3 PCS Simu at USD 15 each/)
  assert.match(wide.preview, /Item added: 4 PCS Viatu at USD 5 each/)
  assert.match(wide.preview, /Invoice total: TZS 435,200 -> TZS 578,200/)
  assert.match(wide.preview, /Balance after: TZS \S+/)
  const corrected = await read('get_shipment', { shipment: cargo.shipment })
  assert.deepEqual([corrected.kg, corrected.total_due, corrected.date, corrected.description, corrected.pieces], [14.5, 578200, '2026-12-01', 'Nguo za watoto, Simu, Viatu', 10])
  assert.deepEqual(corrected.items.map(item => [item.description, Number(item.quantity)]), [['Nguo za watoto', 3], ['Simu', 3], ['Viatu', 4]])
  const kept = await one('select before_snapshot from public.shipment_invoice_corrections order by created_at desc limit 1')
  assert.equal(kept.before_snapshot.shipment_items.length, 2)
  assert.equal((await call('correct_shipment', { ...fix, weight_kg: 14.5, change_items: [{ item: 'simu', quantity: 3 }, { item: 'Nguo', description: 'Nguo za watoto' }], add_items: [{ description: 'Viatu', quantity: 4, price_per_piece: 5 }], shipment_date: '2026-12-01', confirmation_code: wide.code })).text.startsWith('Already saved'), true)
  await save('correct_shipment', { ...fix, change_items: [{ item: 'Viatu', remove: true }], discount: 6000, discount_reason: 'Loyal customer' })
  assert.equal((await read('get_shipment', { shipment: cargo.shipment })).total_due, 520200)
  await save('correct_shipment', { ...fix, rate_usd: 11 })
  assert.equal((await read('get_shipment', { shipment: cargo.shipment })).total_due, 557900)
  await refused('correct_shipment', { ...fix, weight_kg: 1, rate_usd: 1 }, /already paid/)
  await refused('correct_shipment', { ...fix, invoice_currency: 'USD' }, /currency cannot change/)
  await refused('correct_shipment', { ...fix, change_items: [{ item: 'Gari', quantity: 1 }] }, /No item matches/)
  await refused('correct_shipment', { ...fix, weight_kg: 14.5 }, /Nothing to change/)
  await assert.rejects(() => backend.q(`delete from public.shipment_items where description = 'Simu'`), /immutable/)
  pass('kg, rate, items, discount and date of an issued invoice can be corrected, and the old figures are kept')

  await save('correct_invoice_charge', { shipment: cargo.shipment, charge: 'Clearing', new_amount: 3000, reason: 'Typed wrong' })
  await save('correct_invoice_charge', { shipment: cargo.shipment, charge: 'packing', remove: true, reason: 'Not needed' })
  assert.equal((await read('get_shipment', { shipment: cargo.shipment })).total_due, 557900 + 2000 - 5200)
  await refused('correct_invoice_charge', { shipment: cargo.shipment, charge: 'packing', remove: true, reason: 'x' }, /No charge matches/)
  pass('extra charges can be changed and removed')

  // ---- other currency, advances, refunds ----
  const owes = async () => (await read('get_customer', { customer: 'Neema Mfano' }))
  const debt = (await owes()).owes.TZS
  const dollars = await save('record_payment', { shipment: cargo.shipment, amount: 10, currency: 'USD', method: 'Cash', exchange_rate: 2500 })
  assert.match(dollars.preview, /Payment received: USD 10\n[\s\S]*Exchange rate: 1 USD = TZS 2500\nWorth: TZS 25,000/)
  assert.equal((await owes()).owes.TZS, debt - 25000)
  // USD 10 is worth more in the books than TZS 25,000 at 2,600: the rest is an exchange gain.
  assert.equal((await one(`select sum(l.credit - l.debit)::numeric(18,2)::text as gain from public.journal_lines l join public.accounting_accounts a on a.id = l.account_id where a.code = '4095'`)).gain, '0.38')
  await refused('record_payment', { customer: 'Neema Mfano', amount: 9000000, currency: 'TZS', method: 'Cash' }, /keep the rest as an advance/)
  const extra = await save('record_payment', { customer: 'Neema Mfano', amount: 9000000, currency: 'TZS', method: 'Bank Transfer', keep_rest_as_advance: true })
  const rest = 9000000 - (debt - 25000)
  assert.ok(extra.preview.includes(`Kept as advance: TZS ${rest.toLocaleString('en-US')}`))
  assert.deepEqual((await owes()).owes, {})
  assert.deepEqual((await owes()).advances.map(item => item.left), [rest])
  const refundOf = async tracking => (await read('get_shipment', { shipment: tracking })).payments.filter(item => item.status === 'POSTED').map(item => item.receipt_number)
  await save('refund_payment', { receipts: [(await refundOf(cargo.shipment)).at(-1)], reason: 'Wrong invoice' })
  const open = (await owes()).owes.TZS
  assert.ok(open > 0)
  const used = await save('record_payment', { customer: 'Neema Mfano', amount: 1000, currency: 'TZS', use_advance: true })
  assert.match(used.preview, /Use advance: TZS 1,000\n[\s\S]*From advance KML-RCP-/)
  assert.equal((await owes()).owes.TZS, open - 1000)
  assert.deepEqual((await owes()).advances.map(item => item.left), [rest - 1000])
  await refused('record_payment', { customer: 'Neema Mfano', amount: 9e6, currency: 'TZS', use_advance: true }, /only owes|only has/)
  const advanceReceipt = (await owes()).advances[0].receipt
  await refused('refund_payment', { receipts: [advanceReceipt], reason: 'x', confirmation_code: (await preview('refund_payment', { receipts: [advanceReceipt], reason: 'x' })).code }, /has been used on invoices/)
  await refused('refund_payment', { receipts: ['KML-RCP-1'], reason: 'x' }, /No payment has/)
  const balanced = async () => { const sums = await one('select sum(debit)::numeric(18,2)::text as debit, sum(credit)::numeric(18,2)::text as credit from public.accounting_trial_balance'); assert.equal(sums.debit, sums.credit) }
  await balanced()
  const today = await read('list_entries', { kind: 'payments' })
  assert.ok(!today.entries.filter(row => row.kind === 'FROM_ADVANCE').some(row => !row.customer))
  // The demo payment (150), 170 paid above, and the USD 10 received for a TZS invoice.
  assert.equal(today.posted_totals.USD, 330)
  pass('money in another currency, advances, using them and refunds keep the customer and the books right')

  // ---- expenses and entries typed by mistake ----
  const wrong = (await read('list_entries', { kind: 'expenses' })).entries[0].expense_number
  await save('cancel_entry', { entry: wrong, reason: 'Entered twice' })
  await refused('cancel_entry', { entry: wrong, reason: 'x' }, /already voided/)
  const invoiceEntry = (await one(`select entry_number from public.journal_entries where reference_type = 'INVOICE' and status = 'POSTED' limit 1`)).entry_number
  await refused('cancel_entry', { entry: invoiceEntry, reason: 'x' }, /cannot be cancelled here/)
  const forced = await db.rpc('save_through_assistant', { p_request_id: randomUUID(), p_tool: 'cancel_entry', p_summary: 'x', p_args: { entryId: (await one('select id from public.journal_entries where entry_number = $1', [invoiceEntry])).id, reason: 'x' } })
  assert.match(forced.error.message, /Only a posted expense or account entry/)
  await balanced()
  pass('an expense typed by mistake can be cancelled; an invoice cannot')

  // ---- many entries, one confirmation ----
  const list25 = { entries: [
    { tool: 'add_customer', details: { name: 'Baraka Mpya', phone: '0700000009' } },
    { tool: 'create_shipment', details: { customer: 'entry 1', method: 'Air Cargo', destination_city: 'Mwanza', weight_kg: 10, invoice_currency: 'USD', items: [{ description: 'Vitabu', quantity: 2 }] } },
    { tool: 'create_shipment', details: { customer: 'Baraka Mpya', method: 'Air Cargo', destination_city: 'Mwanza', weight_kg: 5, invoice_currency: 'USD', items: [{ description: 'Dawa', quantity: 1 }] } },
    { tool: 'add_invoice_charges', details: { shipment: 'entry 2', charges: [{ name: 'Transport', amount: 20, currency: 'USD' }] } },
    { tool: 'record_payment', details: { customer: 'Baraka Mpya', amount: 130, currency: 'USD', method: 'Cash' } },
  ] }
  const many = await save('save_entries', list25)
  assert.match(many.preview, /5\. Payment received: USD 130[\s\S]*Customer owes: USD 170 -> USD 40/)
  assert.match(many.text, /1\. Customer Baraka Mpya registered as KML-CUS-\d+\.\n2\. Shipment KML-SHP-\S+ created for Baraka Mpya/)
  assert.match(many.text, /\?attach=KML-RCP-\S+,KML-RCP-/)
  assert.deepEqual((await read('get_customer', { customer: 'Baraka Mpya' })).owes, { USD: 40 })
  const customersBefore = await count('customers')
  await refused('save_entries', { entries: [{ tool: 'add_customer', details: { name: 'Nobody' } }, { tool: 'delete_shipment', details: {} }] }, /Entry 2: "delete_shipment" cannot be saved/)
  await refused('save_entries', { entries: [{ tool: 'record_expense', details: { amount: 5 } }] }, /Entry 1 \(Record an expense\): Missing/)
  const doomed = { entries: [{ tool: 'add_customer', details: { name: 'Nobody' } }, { tool: 'update_shipment_status', details: packed }] }
  await refused('save_entries', { ...doomed, confirmation_code: (await preview('save_entries', doomed)).code }, /Nothing was saved. Entry 2 failed: .*Packing List box/)
  assert.equal(await count('customers'), customersBefore)
  pass('many entries are saved with one confirmation, later ones using earlier ones, all or none')

  // ---- combined invoice ----
  const joint = await save('create_combined_invoice', { customer: 'Baraka Mpya', currency: 'USD' })
  const jointNumber = /Combined invoice (\S+) made/.exec(joint.text)[1]
  await save('record_payment', { combined_invoice: jointNumber, amount: 15, currency: 'USD', method: 'Cash' })
  assert.deepEqual((await read('get_customer', { customer: 'Baraka Mpya' })).owes, { USD: 25 })
  await refused('record_payment', { combined_invoice: jointNumber, amount: 26, currency: 'USD', method: 'Cash' }, /only has USD 25 left/)

  // ---- documents ----
  const baraka = (await read('find_shipments', { customer: 'Baraka Mpya' })).shipments[0]
  const receipt = (await read('get_shipment', { shipment: baraka.shipment })).payments[0]?.receipt_number ?? advanceReceipt
  for (const [document, args] of [['invoice', { number: baraka.invoice }], ['goods_received_note', { number: baraka.shipment }], ['receipt', { number: receipt }], ['receipt', { number: advanceReceipt }], ['combined_invoice', { number: jointNumber }], ['statement', { customer: 'Baraka Mpya' }]]) {
    const made = await read('get_document', { document, ...args })
    const token = /^https:\/\/app\.example\.test\/\?document=([0-9a-f]{64})$/.exec(made.link)?.[1]
    assert.ok(token, made.link)
    if (args.customer || document === 'invoice') assert.match(made.whatsapp, /^https:\/\/wa\.me\/255700000009\?text=/)
    await backend.db.exec('reset role')
    const opened = (await one('select public.open_document_share($1) as r', [token])).r
    assert.equal(opened.ok, true)
    assert.ok(opened.payload.settings.company_name)
    assert.doesNotMatch(JSON.stringify(opened.payload), /journal|rate_source|override_reason|internal_note|updated_by/)
  }
  await save('cancel_combined_invoice', { combined_invoice: jointNumber, reason: 'Test' })
  await refused('get_document', { document: 'combined_invoice', number: jointNumber }, /was cancelled/)
  pass('every document gets a secure link and a ready WhatsApp message')

  // ---- photo of a payment ----
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)])
  let served = jpeg
  const withFiles = { ...context, fetchFile: async () => new Response(served) }
  const photo = { download_url: 'https://files.example.test/a?sig=1', file_id: 'file_1', mime_type: 'image/jpeg', file_name: 'slip.jpg' }
  const slip = { customer: 'Baraka Mpya', amount: 5, currency: 'USD', method: 'M-Pesa' }
  const asked = await call('record_payment', { ...slip, photo }, withFiles)
  assert.match(asked.text, /photo will be attached after saving/)
  const attached = await call('record_payment', { ...slip, photo: { ...photo, download_url: 'https://files.example.test/a?sig=2' }, confirmation_code: codeIn(asked.text) }, withFiles)
  assert.match(attached.text, /^SAVED[\s\S]*Photo attached to KML-RCP-/)
  assert.equal(await count('payment_attachments'), 1)
  const second5 = await save('record_payment', slip)
  const number5 = /attach=(\S+)/.exec(second5.text)[1]
  served = Buffer.from('<html>not a picture</html>')
  assert.match((await call('attach_payment_photo', { receipts: [number5], photo }, withFiles)).text, /NOT attached: only JPG, PNG or PDF.*\?attach=/)
  assert.match((await call('attach_payment_photo', { receipts: [number5], photo: { ...photo, download_url: 'http://10.0.0.1/a' } }, withFiles)).text, /NOT attached: the photo has no usable address/)
  served = jpeg
  assert.match((await call('attach_payment_photo', { receipts: [number5], photo }, withFiles)).text, /^Photo attached/)
  assert.match((await call('attach_payment_photo', { receipts: [number5], photo }, withFiles)).text, /already has a photo/)
  assert.match((await call('attach_payment_photo', { receipts: [number5] })).text, /\?attach=KML-RCP/)
  pass('a photo of the payment is attached, or a link to add it is given')

  // ---- reports ----
  const report = async (name, args = {}) => { const answer = await read('get_report', { report: name, ...args }); return answer.sections }
  const [income, costs] = await report('profit_and_loss')
  assert.ok(income.rows.length > 1 && costs.rows.at(-1)[0] === 'Net profit')
  const sheet = (await report('balance_sheet'))[0].rows
  assert.equal(sheet.at(-1)[2], sheet.at(-2)[2])
  assert.equal((await report('cash_flow', { currency: 'TZS' }))[0].rows.length, 4)
  assert.ok((await report('trial_balance'))[0].rows.some(row => row[1] === 'Customer Advances'))
  assert.ok((await report('receivables'))[1].rows.length)
  const ledger = await report('customer_ledger', { customer: 'Neema Mfano' })
  // What the ledger ends with is the debt less the advance the customer still has.
  const tzs = ledger.find(section => section.title === 'Ledger in TZS').rows.at(-1).at(-1)
  const state = await owes()
  assert.equal(Number(tzs.replace(/[^\d-]/g, '')), Math.round((state.owes.TZS ?? 0) - state.advances[0].left))
  assert.ok((await report('customer_balances'))[0].rows.length >= 4)
  for (const name of ['cargo_moved', 'cargo_by_customer', 'cargo_by_destination', 'cargo_in_hand']) assert.ok((await report(name))[0].rows.length, name)
  await refused('get_report', { report: 'customer_ledger' }, /which customer/)
  // The same figures as the Financial Reports screen works out in the browser.
  const books = {
    accounts: (await backend.q('select * from public.accounting_accounts')).map(row => ({ id: row.id, code: row.code, name: row.name, accountType: row.account_type })),
    entries: (await backend.q('select *, entry_date::text as day from public.journal_entries')).map(row => ({ id: row.id, entryDate: row.day, status: row.status, referenceType: row.reference_type })),
    lines: (await backend.q('select * from public.journal_lines')).map(row => ({ journalEntryId: row.journal_entry_id, accountId: row.account_id, debit: Number(row.debit), credit: Number(row.credit) })),
  }
  const dayRates = (await backend.q('select *, rate_date::text as day from public.exchange_rates')).map(row => ({ id: row.id, rateDate: row.day, baseCurrency: row.base_currency, usdToTzs: Number(row.usd_to_tzs), usdToAed: Number(row.usd_to_aed) }))
  const { policy, today: lastDay } = await one(`select exchange_rate_policy as policy, public.business_today()::text as today from public.company_settings where id = 'default'`)
  const amountIn = value => Number(value.replace(/[^\d.-]/g, ''))
  for (const currency of ['USD', 'TZS', 'AED']) {
    const { dataset } = convertDatasetToCurrency(books, currency, dayRates, policy)
    const [, spending] = await report('profit_and_loss', { currency })
    const close = (shown, expected, label) => assert.ok(Math.abs(amountIn(shown) - expected) <= (currency === 'TZS' ? 0.51 : 0.011), `${label} ${currency}: ${shown} / ${expected}`)
    close(spending.rows.at(-1)[1], incomeStatement(dataset, undefined, lastDay).netProfit, 'net profit')
    close((await report('balance_sheet', { currency }))[0].rows.at(-2)[2], balanceSheet(dataset, lastDay).totalAssets, 'assets')
    const cash = cashFlow(dataset, undefined, lastDay)
    const shown = (await report('cash_flow', { currency }))[0].rows
    close(shown[0][1], cash.customerReceipts, 'receipts'); close(shown[2][1], cash.expensePayments, 'spending'); close(shown[3][1], cash.netOperatingCash, 'cash')
  }
  pass('the reports come back as tables and agree with the balances')

  // ---- log and access ----
  const log = await read('list_entries', { kind: 'made_by_assistant' })
  assert.equal(log.found, await count('assistant_entries'))
  assert.ok(log.entries.every(row => row.staff_name === 'Demo Administrator'))
  pass('every entry made through an assistant is logged with the staff member')

  const [manager, staff] = [randomUUID(), randomUUID()]
  await backend.q(`insert into auth.users(id,email) values($1,'m@example.test'),($2,'s@example.test')`, [manager, staff])
  await backend.q(`update public.staff_profiles set name='Musa Manager', role='Manager', active=true, must_change_password=false where id=$1`, [manager])
  await backend.q(`update public.staff_profiles set name='Salim Staff', role='Operations Staff', active=true, must_change_password=false where id=$1`, [staff])
  backend.signInAs(staff)
  await refused('find_customers', {}, /only for Admins and Managers/, { ...context, userId: staff })
  const direct = await db.rpc('save_through_assistant', { p_request_id: randomUUID(), p_tool: 'add_customer', p_summary: 'x', p_args: { name: 'Sneaky', company: '', phone: '', email: '', address: '', city: '' } })
  assert.match(direct.error.message, /Manager or Admin/)
  assert.equal((await one(`select count(*)::int as n from public.customers where name = 'Sneaky'`)).n, 0)
  assert.equal((await db.from('assistant_entries').select('request_id')).data.length, 0)
  backend.signInAs(manager)
  const asManager = { ...context, userId: manager }
  assert.equal((await call('find_customers', {}, asManager)).isError, false)
  assert.equal((await db.from('assistant_entries').select('request_id')).data.length, 0)
  await refused('record_payment', { ...pay, confirmation_code: shown.code }, /not for these details/, asManager)
  await refused('refund_payment', { receipts: [number5], reason: 'x' }, /Only an Admin/, asManager)
  await backend.q("select set_config('request.jwt.claim.sub', '', false)")
  await backend.q(`update public.staff_profiles set permissions_mode='CUSTOM', permissions='{customers.view}' where id=$1`, [manager])
  await refused('record_payment', pay, /does not have permission/, asManager)
  await refused('save_entries', { entries: [{ tool: 'record_payment', details: pay }] }, /does not have permission/, asManager)
  await backend.q("select set_config('request.jwt.claim.sub', '', false)")
  await backend.q(`update public.staff_profiles set active=false where id=$1`, [manager])
  await refused('find_customers', {}, /not active/, asManager)
  pass("other staff, someone else's code, limited managers and disabled accounts are refused")

  await backend.db.exec('reset role; set role anon')
  await assert.rejects(() => backend.q(`select public.save_through_assistant(gen_random_uuid(), 'x', 'x', '{}')`), /permission denied/)
  pass('nobody can use it without signing in')
  console.log(`\n${checks} checks passed`)
} finally { await backend.close() }
