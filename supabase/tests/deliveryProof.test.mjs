import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261216160000_delivery_proof_photos: attaching a delivery photo to a
// shipment's delivery confirmation, and 20261216150000: new shipments are
// dated in the company time zone.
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

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])

  await sql("update public.company_settings set document_number_timezone='Pacific/Kiritimati' where id='default'")
  const kiritimati = (await sql("select to_char(now() at time zone 'Pacific/Kiritimati', 'YYYY-MM-DD') as d"))[0].d
  await as(admin, 'authenticated')
  assert.equal((await sql('select public.business_today() as d'))[0].d, kiritimati)
  const created = (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
    [randomUUID(), JSON.stringify(body), JSON.stringify(items)]))[0].r
  const { id } = created.shipment
  assert.equal(created.shipment.created_at, kiritimati)
  assert.equal(Number(created.shipment.weight_kg), 250, 'Sea Cargo keeps the weight entered at creation')
  await as(null)
  await sql("update public.company_settings set document_number_timezone='Not/AZone' where id='default'")
  assert.equal((await sql('select public.business_today() as d'))[0].d, (await sql("select to_char(now() at time zone 'Asia/Dubai', 'YYYY-MM-DD') as d"))[0].d)
  pass('new shipments are dated in the company time zone (invalid zones fall back to Asia/Dubai); Sea Cargo keeps its kg')

  await as(staff, 'authenticated')
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/1734300000000.jpg`]), /no delivery confirmation/)
  await as(null)
  await sql(`insert into public.shipment_delivery_confirmations(shipment_id, recipient_name, recipient_phone, delivered_at, released_by)
             values ($1, 'Collector', '0712000000', now(), $2)`, [id, staff])

  await as(staff, 'authenticated')
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, 'other-shipment/1734300000000.jpg']), /not valid/)
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/../../x.jpg`]), /not valid/)
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/1734300000000.exe`]), /not valid/)
  const attached = (await sql('select public.attach_delivery_proof($1, $2) as r', [id, `${id}/1734300000000.jpg`]))[0].r
  assert.equal(attached.proof_storage_path, `${id}/1734300000000.jpg`)
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/1734300000001.jpg`]), /Only an Admin/)
  pass('staff attach one delivery photo to a delivered shipment; bad paths and replacing are refused')

  await as(admin, 'authenticated')
  await sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/1734300000002.png`])
  const audit = await sql("select actor_name, details from public.business_audit_log where action='DELIVERY_PROOF_ATTACHED' order by occurred_at")
  assert.equal(audit.length, 2)
  assert.equal(audit[1].details.replaced_path, `${id}/1734300000000.jpg`)
  pass('an Admin can replace the photo and every attach is in the activity log')

  await as(null, 'anon')
  await assert.rejects(() => sql('select public.attach_delivery_proof($1, $2)', [id, `${id}/1734300000003.jpg`]), /permission denied|active staff/)
  pass('anonymous callers cannot attach photos')

  console.log(`SUCCESS: ${checks} delivery proof checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
