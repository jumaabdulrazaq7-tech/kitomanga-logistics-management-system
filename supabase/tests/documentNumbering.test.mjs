import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// KITOMANGA document numbering (KML-SHP / KML-INV / KML-RCP / KML-PL / KML-CUS),
// idempotent create_shipment(), company settings columns and access rules.
// Concurrency (two transactions racing for a counter row) is covered by the
// counter's INSERT .. ON CONFLICT DO UPDATE row lock; PGlite is a single
// connection, so this suite verifies the numbering rules, atomicity and retries.
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
const staff = '33333333-3333-3333-3333-333333333333'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const actor = async id => sql("select set_config('request.jwt.claim.sub', $1, false)", [id])
const as = async (id, role = 'authenticated') => { await db.exec('reset role'); await actor(id); await db.exec(`set role ${role}`) }
const day = (await sql("select to_char(now() at time zone 'Asia/Dubai', 'YYYYMMDD') as day"))[0].day

const shipment = (changes = {}) => ({
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 2, shippingRate: 'USD 12 / KG',
  baseRate: 120, otherCharges: 0, discount: 0, totalAmount: 120, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 12, appliedRateUsd: 12, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 120, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 120,
  notes: '', createdBy: 'tester@example.test', ...changes,
})
const items = [{ itemNumber: 1, description: 'Box of parts', quantity: 2, unit: 'BOX', sortOrder: 0 }]
const create = async (requestId = randomUUID(), body = shipment(), cargo = items) =>
  (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as result',
    [requestId, JSON.stringify(body), JSON.stringify(cargo)]))[0].result
const count = async () => Number((await sql('select count(*) as n from public.shipments'))[0].n)
const pay = async (shipmentId, amount, key = randomUUID()) =>
  (await sql("select public.record_payment($1, $2, 'USD', 'Cash', current_date, 'synthetic', $3::uuid) as result", [shipmentId, amount, key]))[0].result
const seq = n => String(n).padStart(4, '0')

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set must_change_password=false,active=true where id=$1", [staff])

  const settings = (await sql("select * from public.company_settings where id='default'"))[0]
  assert.equal(settings.company_name, 'KITOMANGA LOGISTICS')
  assert.equal(settings.tracking_prefix, 'KML-SHP')
  assert.equal(settings.invoice_prefix, 'KML-INV')
  assert.equal(settings.receipt_prefix, 'KML-RCP')
  assert.equal(settings.packing_list_prefix, 'KML-PL')
  assert.equal(settings.customer_prefix, 'KML-CUS')
  assert.equal(settings.phone, '')
  assert.equal(settings.email, '')
  pass('default company settings row exists with KML prefixes and no invented contact details')

  await as(admin)
  const first = await create()
  assert.equal(first.replayed, false)
  assert.equal(first.shipment.tracking_number, `KML-SHP-${day}-0001`)
  assert.equal(first.shipment.invoice_number, `KML-INV-${day}-0001`)
  assert.ok(first.shipment.invoice_finalized_at)
  assert.equal(first.shipment.shipment_items.length, 1)
  // The shipment's date uses the same (company) day as its number, not the UTC day.
  assert.equal(first.shipment.created_at.replaceAll('-', ''), day)
  pass('shipment and invoice numbers are assigned on the server: KML-SHP/KML-INV-YYYYMMDD-0001')

  const sequential = []
  for (let i = 0; i < 3; i++) sequential.push((await create()).shipment.tracking_number)
  assert.deepEqual(sequential, [2, 3, 4].map(n => `KML-SHP-${day}-${seq(n)}`))
  const [a, b] = await Promise.all([create(), create()])
  assert.notEqual(a.shipment.invoice_number, b.shipment.invoice_number)
  pass('sequential and simultaneous requests get consecutive, distinct numbers')

  await as(staff)
  const byStaff = await create()
  assert.equal(byStaff.shipment.tracking_number, `KML-SHP-${day}-0007`)
  await assert.rejects(() => create(randomUUID(), shipment({ appliedRateUsd: 15, rateOverridden: true, overrideReason: 'x' })), /Only Admin or Manager/)
  pass('a second staff account shares the counter; rate-override rules still apply')

  const before = await count()
  const failedKey = randomUUID()
  await assert.rejects(() => create(failedKey, shipment(), [{ itemNumber: 1, description: '', quantity: 1, unit: 'PCS', sortOrder: 0 }]), /description/)
  assert.equal(await count(), before)
  const retried = await create(failedKey, shipment(), items)
  assert.equal(retried.shipment.tracking_number, `KML-SHP-${day}-0008`)
  pass('a failed creation rolls back completely (no number used) and can be retried safely')

  const key = randomUUID()
  const click1 = await create(key)
  const click2 = await create(key)
  assert.equal(click2.replayed, true)
  assert.equal(click2.shipment.invoice_number, click1.shipment.invoice_number)
  await assert.rejects(() => create(key, shipment({ weightKg: 99 })), /already used/)
  pass('double click / network retry with the same request ID returns the same shipment')

  await as(admin)
  const r1 = await pay(first.shipment.id, 50)
  const r2 = await pay(first.shipment.id, 20)
  assert.equal(r1.receipt_number ?? r1.payment?.receipt_number, `KML-RCP-${day}-0001`)
  assert.equal(r2.receipt_number ?? r2.payment?.receipt_number, `KML-RCP-${day}-0002`)
  const idemKey = randomUUID()
  const p1 = await pay(first.shipment.id, 10, idemKey)
  const p2 = await pay(first.shipment.id, 10, idemKey)
  assert.equal(JSON.stringify(p1.receipt_number ?? p1.payment?.receipt_number), JSON.stringify(p2.receipt_number ?? p2.payment?.receipt_number))
  await assert.rejects(() => pay(first.shipment.id, 1000), /exceeds/)
  pass('receipts are numbered KML-RCP-YYYYMMDD-NNNN, idempotent, and overpayment is rejected')

  const customer = (await sql(`insert into public.customers(id,name,phone,customer_code,created_at,updated_at)
    values('c-1','Synthetic Customer One','+255700000001','HACKED-1',current_date::text,current_date::text) returning customer_code`))[0]
  const customer2 = (await sql(`insert into public.customers(id,name,created_at,updated_at)
    values('c-2','Synthetic Customer Two',current_date::text,current_date::text) returning customer_code`))[0]
  assert.equal(customer.customer_code, 'KML-CUS-0001')
  assert.equal(customer2.customer_code, 'KML-CUS-0002')
  await assert.rejects(() => sql("update public.customers set customer_code='X' where id='c-1'"), /cannot be changed/)
  pass('customer numbers KML-CUS-0001.. are assigned by the server and cannot be overridden or edited')

  const pl = (await sql(`insert into public.packing_lists(id,list_id,shipment_type,created_at,updated_at,created_by)
    values('pl-1','PENDING-x','Air Cargo',current_date::text,current_date::text,'tester') returning list_id`))[0]
  const pl2 = (await sql(`insert into public.packing_lists(id,list_id,shipment_type,created_at,updated_at,created_by)
    values('pl-2','PENDING-y','Sea Cargo',current_date::text,current_date::text,'tester') returning list_id`))[0]
  assert.equal(pl.list_id, `KML-PL-${day}-0001`)
  assert.equal(pl2.list_id, `KML-PL-${day}-0002`)
  await assert.rejects(() => sql("update public.packing_lists set list_id='X' where id='pl-1'"), /cannot be changed/)
  pass('packing list numbers KML-PL-YYYYMMDD-NNNN are assigned by the server and immutable')

  await sql(`update public.company_settings set tracking_prefix='KITO-SHP', invoice_prefix='KITO-INV', short_name='KITOMANGA',
    phone='+000 000 000', whatsapp='', dubai_address='Synthetic', invoice_footer='Synthetic footer', payment_methods=array['Cash'],
    branches='[{"name":"Synthetic branch","address":"","phone":"","email":""}]'::jsonb where id='default'`)
  const custom = await create()
  assert.equal(custom.shipment.tracking_number, `KITO-SHP-${day}-0010`)
  assert.equal(custom.shipment.invoice_number, `KITO-INV-${day}-0010`)
  await assert.rejects(() => sql("update public.company_settings set receipt_prefix='bad prefix!' where id='default'"), /format_check/)
  await assert.rejects(() => sql("update public.company_settings set primary_color='blue' where id='default'"), /hex_check/)
  const audit = await sql('select changed_fields from public.company_settings_audit order by id desc limit 1')
  assert.ok(audit[0].changed_fields.includes('tracking_prefix'))
  await sql("update public.company_settings set tracking_prefix='KML-SHP', invoice_prefix='KML-INV' where id='default'")
  pass('admins can save every settings column; prefixes are configurable and validated; changes are audited')

  await db.exec('reset role')
  await actor('')
  await sql("update public.staff_profiles set role='Manager' where id=$1", [staff])
  await as(staff)
  const updated = await sql("update public.company_settings set company_name='Hijacked' where id='default' returning id")
  assert.equal(updated.length, 0)
  await db.exec('reset role')
  await actor('')
  await sql("update public.staff_profiles set role='Operations Staff' where id=$1", [staff])
  await as(staff)
  await assert.rejects(() => sql('select * from public.company_settings_audit'), /permission denied/).catch(async () => {
    assert.equal((await sql('select * from public.company_settings_audit')).length, 0)
  })
  pass('Managers and operations staff cannot change company settings or read the settings audit')

  await assert.rejects(() => sql("update public.shipments set invoice_number='INV-OTHER' where id=$1", [first.shipment.id]), /immutable/)
  await assert.rejects(() => sql('select * from public.document_number_counters'), /permission denied/)
  await assert.rejects(() => sql("select public.next_document_number('RECEIPT')"), /permission denied/)
  await assert.rejects(() => sql('select public.allocate_shipment_numbers()'), /permission denied/)
  await as('', 'anon')
  await assert.rejects(() => create(), /permission denied/)
  await db.exec('reset role')
  await actor('')
  await sql('update public.staff_profiles set active=false where id=$1', [staff])
  await as(staff)
  await assert.rejects(() => create(), /active staff session/)
  pass('counters are server-only; anonymous and disabled users cannot create shipments')

  await db.exec('reset role')
  assert.equal((await sql('select invoice_number from public.shipments group by invoice_number having count(*) > 1')).length, 0)
  assert.equal((await sql('select tracking_number from public.shipments group by tracking_number having count(*) > 1')).length, 0)
  assert.equal((await sql('select receipt_number from public.payment_records group by receipt_number having count(*) > 1')).length, 0)
  const unbalanced = await sql('select e.id from public.journal_entries e join public.journal_lines l on l.journal_entry_id=e.id group by e.id having sum(l.debit) <> sum(l.credit)')
  assert.equal(unbalanced.length, 0)
  pass('no duplicate shipment, invoice or receipt numbers; all journals balance')
  console.log(`SUCCESS: ${checks} PostgreSQL document numbering checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
