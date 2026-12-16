import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Shipment drafts: autosaved, unfinished shipment entries.
// Verifies drafts are private to their author, use no document numbers and
// never show up as shipments (lists, tracking, reports).
const db = await database()
const alice = '11111111-1111-1111-1111-111111111111'
const bob = '22222222-2222-2222-2222-222222222222'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role) => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}
const save = (id, step, label, form) => sql(
  'select * from public.save_shipment_draft($1::uuid, $2, $3, $4, $5::jsonb)',
  [id, step, label, 'Air Cargo', JSON.stringify(form)],
)

try {
  for (const [id, email] of [[alice, 'alice@example.test'], [bob, 'bob@example.test']]) {
    await sql('insert into auth.users(id,email) values($1,$2)', [id, email])
    await sql("update public.staff_profiles set role='Operations Staff',must_change_password=false,active=true where id=$1", [id])
  }
  const countersBefore = await sql('select * from public.document_number_counters order by 1, 2')

  await as(alice, 'authenticated')
  const draftId = randomUUID()
  const [created] = await save(draftId, 2, 'Demo Customer', { customerSearch: 'Demo Customer', items: [{ description: 'Box' }] })
  assert.equal(created.id, draftId)
  assert.equal(created.created_by, alice)
  assert.equal(created.current_step, 2)
  pass('staff can create a draft through save_shipment_draft')

  const [updated] = await save(draftId, 9, 'Demo Customer', { customerSearch: 'Demo Customer', weightKg: '12' })
  assert.equal(updated.current_step, 7)
  assert.equal(updated.form_data.weightKg, '12')
  assert.equal((await sql('select count(*)::int n from public.shipment_drafts'))[0].n, 1)
  pass('saving again updates the same draft (step clamped to the last step)')

  await as(bob, 'authenticated')
  assert.equal((await sql('select count(*)::int n from public.shipment_drafts'))[0].n, 0)
  await assert.rejects(save(draftId, 3, 'Hijack', {}))
  assert.equal((await sql('delete from public.shipment_drafts where id=$1 returning id', [draftId])).length, 0)
  await as(alice, 'authenticated')
  assert.equal((await sql('select customer_label from public.shipment_drafts where id=$1', [draftId]))[0].customer_label, 'Demo Customer')
  pass('another staff member cannot read, overwrite or delete the draft')

  await as(null, 'anon')
  await assert.rejects(sql('select count(*) from public.shipment_drafts'))
  pass('anonymous visitors have no access to drafts')

  await as(alice, 'authenticated')
  assert.equal((await sql('select count(*)::int n from public.shipments'))[0].n, 0)
  await as(null)
  const countersAfter = await sql('select * from public.document_number_counters order by 1, 2')
  assert.deepEqual(countersAfter, countersBefore)
  assert.equal((await sql('select public.get_public_shipment_tracking($1) as r', ['KML-SHP-00000000-0001']))[0].r, null)
  pass('a draft is not a shipment and consumes no document number')

  await as(alice, 'authenticated')
  assert.equal((await sql('delete from public.shipment_drafts where id=$1 returning id', [draftId])).length, 1)
  pass('the author can discard the draft')

  await as(null)
  await sql("update public.staff_profiles set active=false where id=$1", [alice])
  await as(alice, 'authenticated')
  await assert.rejects(save(randomUUID(), 0, 'x', {}))
  pass('deactivated staff cannot save drafts')

  console.log(`\n${checks} shipment draft checks passed`)
}
finally { await db.close() }
