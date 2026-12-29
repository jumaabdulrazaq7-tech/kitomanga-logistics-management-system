import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createBackend, ADMIN_ID } from '../../scripts/e2e/localBackend.mjs'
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
    if (saving && failNext === 'before') { failNext = null; throw new TypeError('fetch failed') }
    const answer = await backend.handle(init.method ?? 'GET', String(input), Object.fromEntries(new Headers(init.headers)), init.body)
    if (saving && failNext === 'after') { failNext = null; throw new TypeError('fetch failed') }
    return new Response(answer.body === null && answer.status === 204 ? null : JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
  } },
})
const context = { db, userId: ADMIN_ID, secret: 'test-secret' }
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
    assert.equal('confirmation_code' in tool.inputSchema.properties, !tool.annotations.readOnlyHint, tool.name)
    for (const name of tool.inputSchema.required ?? []) assert.ok(tool.inputSchema.properties[name], `${tool.name}.${name}`)
  }
  assert.ok(!tools.some(tool => /delete|void|refund|staff/.test(tool.name)))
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
  assert.match(paid.text, /^SAVED\.\nPayment USD 100 recorded, receipt KML-RCP-\d{8}-\d{4}\. Left on invoice .*: USD 170\.$/)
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
  await refused('record_payment', { ...pay, currency: 'TZS' }, /must be in USD/)
  await refused('record_payment', { ...pay, method: 'Bitcoin' }, /must be one of/)
  await refused('record_payment', { ...pay, date: '2999-01-01' }, /future/)
  await refused('record_payment', { ...pay, date: '2026-02-30' }, /real date/)
  await refused('record_payment', { ...pay, amount: '100' }, /must be a number/)
  await refused('record_payment', { ...pay, customer: 'Demo Customer One' }, /not both/)
  await refused('record_payment', { ...pay, extra: 1 }, /Unknown detail/)
  await refused('record_payment', { shipment: first.shipment }, /Missing: amount, currency, method/)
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
  await backend.q("select set_config('request.jwt.claim.sub', '', false)")
  await backend.q(`update public.staff_profiles set permissions_mode='CUSTOM', permissions='{customers.view}' where id=$1`, [manager])
  await refused('record_payment', pay, /does not have permission/, asManager)
  await backend.q("select set_config('request.jwt.claim.sub', '', false)")
  await backend.q(`update public.staff_profiles set active=false where id=$1`, [manager])
  await refused('find_customers', {}, /not active/, asManager)
  pass("other staff, someone else's code, limited managers and disabled accounts are refused")

  await backend.db.exec('reset role; set role anon')
  await assert.rejects(() => backend.q(`select public.save_through_assistant(gen_random_uuid(), 'x', 'x', '{}')`), /permission denied/)
  pass('nobody can use it without signing in')
  console.log(`\n${checks} checks passed`)
} finally { await backend.close() }
