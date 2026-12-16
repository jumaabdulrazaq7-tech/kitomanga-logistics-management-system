import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261216170000 (more statuses + timeline), 20261216171000 (document
// sharing links) and 20261216172000 (payment receipt attachments).
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
const staff = '22222222-2222-2222-2222-222222222222'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role) => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}
const move = (id, status, extra = {}) => sql(
  `select public.transition_shipment_status($1, $2, $3, $4, $5, $6, null, null, $7, $8, null, $9::timestamptz) as r`,
  [id, status, extra.location ?? 'Dar es Salaam', extra.publicNote ?? null, extra.internalNote ?? null,
    extra.customsType ?? null, extra.reason ?? null, extra.recipient ?? null, extra.deliveredAt ?? null])

const body = {
  status: 'RECEIVED', shipmentType: 'Sea Cargo', cargoCategory: 'General Cargo', serviceType: 'Sea Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 250, volumeCbm: 2, pcs: 2, shippingRate: 'USD 100 / CBM',
  baseRate: 200, otherCharges: 0, discount: 0, totalAmount: 200, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'CBM', standardRateUsd: 100, appliedRateUsd: 100, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 200, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 200,
  notes: '', createdBy: 'tester@example.test',
}
const items = [{ itemNumber: 1, description: 'Furniture', quantity: 2, unit: 'PCS', sortOrder: 0 }]
const newShipment = async () => (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
  [randomUUID(), JSON.stringify(body), JSON.stringify(items)]))[0].r.shipment

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set name='Asha Admin', role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set name='Sefu Staff', role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])

  // --- Status changes -------------------------------------------------------
  await as(admin, 'authenticated')
  const shipment = await newShipment()
  const id = shipment.id
  await as(staff, 'authenticated')
  await move(id, 'PROCESSING')
  await move(id, 'READY_FOR_PACKING', { internalNote: 'Waiting for boxes' })
  await assert.rejects(() => move(id, 'RECEIVED'), /Reason for status correction/)
  await assert.rejects(() => move(id, 'DISPATCHED'), /Reason for status correction/)
  await move(id, 'RECEIVED', { reason: 'Picked the wrong step' })
  const [back] = await sql("select is_correction, changed_by_name from public.shipment_status_history where shipment_id=$1 and new_status='RECEIVED' and is_correction", [id])
  assert.equal(back.is_correction, true)
  assert.equal(back.changed_by_name, 'Sefu Staff')
  pass('staff can move through optional steps; going back or skipping a milestone needs a reason, and staff can do it with one')

  await as(admin, 'authenticated')
  await assert.rejects(() => move(id, 'ON_TRANSIT'), /Reason for status correction/)
  await move(id, 'ON_TRANSIT', { reason: 'Packed and shipped outside the system' })
  await as(staff, 'authenticated')
  const before = Date.now()
  await move(id, 'IN_CUSTOMS', { customsType: 'SEA_PORT', publicNote: 'At Dar port', internalNote: 'Agent: Bakari' })
  const inCustoms = (await sql(`select * from public.shipment_status_history where shipment_id=$1 and new_status='IN_CUSTOMS'`, [id]))[0]
  assert.equal(inCustoms.previous_status, 'ON_TRANSIT')
  assert.equal(inCustoms.changed_by, staff)
  assert.equal(inCustoms.changed_by_name, 'Sefu Staff')
  assert.equal(inCustoms.internal_note, 'Agent: Bakari')
  assert.equal(inCustoms.is_correction, false)
  assert.ok(Math.abs(new Date(inCustoms.changed_at).getTime() - before) < 60_000)
  pass('In Transit -> In Customs records previous and new status, the user, the exact time and the notes')

  await assert.rejects(() => move(id, 'READY_FOR_DELIVERY'), /Reason for status correction/)
  await move(id, 'CUSTOMS_CLEARED')
  await move(id, 'ARRIVED')
  await move(id, 'OUT_FOR_DELIVERY')
  await assert.rejects(() => move(id, 'DELIVERED'), /Recipient name/)
  await move(id, 'DELIVERED', { recipient: 'Juma Collector', deliveredAt: new Date().toISOString() })
  const now = (await sql('select status from public.shipments where id=$1', [id]))[0]
  assert.equal(now.status, 'DELIVERED')
  assert.equal((await sql('select count(*)::int as n from public.shipment_delivery_confirmations where shipment_id=$1', [id]))[0].n, 1)
  pass('customs cleared -> arrived -> out for delivery -> delivered works and delivery is confirmed')

  const timeline = await sql(`select previous_status, new_status from public.shipment_status_history where shipment_id=$1 order by changed_at, id`, [id])
  assert.deepEqual(timeline.map(row => row.new_status), ['RECEIVED', 'PROCESSING', 'READY_FOR_PACKING', 'RECEIVED', 'ON_TRANSIT', 'IN_CUSTOMS', 'CUSTOMS_CLEARED', 'ARRIVED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
  pass('the timeline lists every change in order')

  // Hold and cancel events
  await as(admin, 'authenticated')
  const second = await newShipment()
  await as(staff, 'authenticated')
  await sql('select public.set_shipment_hold($1, true, $2)', [second.id, 'Customer asked to wait'])
  await sql('select public.set_shipment_hold($1, false, null)', [second.id])
  await as(admin, 'authenticated')
  await sql('select public.void_shipment($1, $2)', [second.id, 'Customer cancelled'])
  await assert.rejects(() => move(second.id, 'PROCESSING'), /cancelled/)
  await sql('select public.unvoid_shipment($1)', [second.id])
  await move(second.id, 'PROCESSING')
  const flags = await sql(`select event_type, changed_by_name, internal_note from public.shipment_status_history where shipment_id=$1 and event_type <> 'STATUS' order by changed_at, id`, [second.id])
  assert.deepEqual(flags.map(row => row.event_type), ['HOLD_APPLIED', 'HOLD_RELEASED', 'CANCELLED', 'RESTORED'])
  assert.equal(flags[0].changed_by_name, 'Sefu Staff')
  assert.equal(flags[0].internal_note, 'Customer asked to wait')
  assert.equal(flags[2].internal_note, 'Customer cancelled')
  pass('hold, release, cancel and restore appear in the timeline; a cancelled shipment cannot change status')

  await as(null, 'anon')
  const tracking = (await sql('select public.track_shipment($1) as r', [second.tracking_number]))[0].r
  assert.deepEqual(tracking.history.map(event => event.status), ['RECEIVED', 'PROCESSING'])
  const website = (await sql('select public.get_public_shipment_tracking($1) as r', [second.tracking_number]))[0].r
  assert.equal(website.current_status, 'Processing')
  assert.equal(website.timeline.length, 7)
  assert.equal(website.timeline.filter(step => step.completed).length, 1)
  pass('public tracking shows only status changes (no hold or cancel notes) and the website keeps 7 steps')

  // --- Document sharing ------------------------------------------------------
  await as(null)
  const path = `${randomUUID()}.pdf`
  await sql(`insert into storage.objects(bucket_id, name) values ('shared-documents', $1)`, [path])
  await as(staff, 'authenticated')
  const share = (await sql(`select public.create_document_share('INVOICE', $1, 'invoice.pdf', $2, 'WHATSAPP', '0712000000', $3) as r`,
    [shipment.invoice_number || 'KML-INV-1', path, id]))[0].r
  assert.match(share.token, /^[0-9a-f]{64}$/)
  const stored = (await sql('select * from public.document_shares where id=$1', [share.id]))[0]
  assert.notEqual(stored.token_hash, share.token)
  assert.equal(stored.created_by_name, 'Sefu Staff')
  assert.ok(new Date(stored.expires_at).getTime() - Date.now() > 71 * 3600_000)
  await assert.rejects(() => sql(`select public.create_document_share('INVOICE', 'X', 'invoice.pdf', $1, 'EMAIL', 'not-an-email', $2)`, [path, id]), /valid email/)
  await assert.rejects(() => sql(`select public.create_document_share('INVOICE', 'X', 'invoice.pdf', 'private/../x.pdf', 'LINK', null, $1)`, [id]), /not valid/)
  await assert.rejects(() => sql(`select public.create_document_share('INVOICE', 'X', 'invoice.pdf', $1, 'LINK', null, $2)`, [`${randomUUID()}.pdf`, id]), /not uploaded/)
  await assert.rejects(() => sql('select public.open_document_share($1)', [share.token]), /permission denied/)
  await assert.rejects(() => sql('update public.document_shares set expires_at = now() + interval \'1 year\''), /permission denied/)
  pass('staff create a share link; only a hash of the token is stored and links are validated')

  await as(null, 'anon')
  await assert.rejects(() => sql(`select public.create_document_share('INVOICE', 'X', 'invoice.pdf', $1, 'LINK', null, $2)`, [path, id]), /permission denied/)
  await assert.rejects(() => sql('select * from public.document_shares'), /permission denied/)
  pass('anonymous users cannot create shares or read the share list')

  await as(null) // the Edge Function uses the service role
  const opened = (await sql('select public.open_document_share($1) as r', [share.token]))[0].r
  assert.equal(opened.ok, true)
  assert.equal(opened.storage_path, path)
  assert.equal((await sql('select public.open_document_share($1) as r', ['0'.repeat(64)]))[0].r.reason, 'NOT_FOUND')
  assert.equal((await sql('select access_count from public.document_shares where id=$1', [share.id]))[0].access_count, 1)
  await sql(`update public.document_shares set expires_at = now() - interval '1 minute' where id=$1`, [share.id])
  assert.equal((await sql('select public.open_document_share($1) as r', [share.token]))[0].r.reason, 'EXPIRED')
  await sql(`update public.document_shares set expires_at = now() + interval '1 hour' where id=$1`, [share.id])
  await as(staff, 'authenticated')
  await sql('select public.revoke_document_share($1)', [share.id])
  await as(null)
  assert.equal((await sql('select public.open_document_share($1) as r', [share.token]))[0].r.reason, 'REVOKED')
  await sql('select public.record_document_share_email($1, true, null, $2)', [share.id, staff])
  const shareAudit = await sql(`select action from public.business_audit_log where entity_type='document_share' order by occurred_at`)
  assert.deepEqual(shareAudit.map(row => row.action), ['DOCUMENT_SHARED', 'DOCUMENT_SHARE_OPENED', 'DOCUMENT_SHARE_REVOKED', 'DOCUMENT_EMAILED'])
  pass('links open until they expire or are revoked; every share, open and email is logged')

  // --- Payment receipts ------------------------------------------------------
  await as(admin, 'authenticated')
  const third = await newShipment()
  const pay = async () => (await sql(`select public.record_payment($1, 40, 'USD', 'Cash', current_date, 'deposit', $2::uuid) as r`, [third.id, randomUUID()]))[0].r
  const p1 = await pay()
  const p2 = await pay()
  const p3 = await pay()
  const paymentId = row => row.payment?.id ?? row.id
  const [id1, id2, id3] = [paymentId(p1), paymentId(p2), paymentId(p3)]
  assert.ok(id1 && id2 && id3, 'record_payment returns the payment id')

  await as(staff, 'authenticated')
  const jpg = (await sql(`select * from public.attach_payment_receipt($1, $2, 'mpesa.jpg', 'image/jpeg', 120000)`, [id1, `${id1}/1734300000000.jpg`]))[0]
  assert.equal(jpg.uploaded_by_name, 'Sefu Staff')
  await sql(`select public.attach_payment_receipt($1, $2, 'bank-slip.pdf', 'application/pdf', 300000)`, [id2, `${id2}/1734300000001.pdf`])
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.jpg', 'image/jpeg', 100)`, [id1, `${id1}/1734300000002.jpg`]), /Only an Admin/)
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.pdf', 'application/pdf', 100)`, [id3, `${id3}/1734300000003.jpg`]), /does not match/)
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.exe', 'application/x-msdownload', 100)`, [id3, `${id3}/1734300000003.pdf`]), /JPG, PNG or PDF/)
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.pdf', 'application/pdf', 6000000)`, [id3, `${id3}/1734300000003.pdf`]), /5 MB/)
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.pdf', 'application/pdf', 100)`, [id3, `${id1}/1734300000003.pdf`]), /not valid/)
  await assert.rejects(() => sql(`select public.remove_payment_receipt($1)`, [id1]), /Only an active Admin/)
  const rows = await sql('select payment_id, mime_type from public.payment_attachments order by uploaded_at')
  assert.deepEqual(rows.map(row => row.mime_type), ['image/jpeg', 'application/pdf'])
  pass('staff attach a JPG and a PDF receipt; wrong types, sizes, paths and replacing are refused')

  await as(admin, 'authenticated')
  await sql(`select public.attach_payment_receipt($1, $2, 'new.png', 'image/png', 1000)`, [id1, `${id1}/1734300000009.png`])
  await sql(`select public.remove_payment_receipt($1)`, [id2])
  const receiptAudit = await sql(`select action from public.business_audit_log where entity_type='payment' and action like 'PAYMENT_RECEIPT%' order by occurred_at`)
  assert.deepEqual(receiptAudit.map(row => row.action), ['PAYMENT_RECEIPT_ATTACHED', 'PAYMENT_RECEIPT_ATTACHED', 'PAYMENT_RECEIPT_REPLACED', 'PAYMENT_RECEIPT_REMOVED'])
  assert.equal((await sql('select count(*)::int as n from public.payment_records where shipment_id=$1', [third.id]))[0].n, 3)
  pass('an Admin can replace or remove a receipt, it is all logged, and payments without receipts are unchanged')

  await as(null, 'anon')
  await assert.rejects(() => sql('select * from public.payment_attachments'), /permission denied/)
  await assert.rejects(() => sql(`select public.attach_payment_receipt($1, $2, 'x.jpg', 'image/jpeg', 100)`, [id3, `${id3}/1734300000004.jpg`]), /permission denied/)
  pass('anonymous users cannot read or attach payment receipts')

  console.log(`SUCCESS: ${checks} status, sharing and receipt checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
