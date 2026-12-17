import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'

// Customer reviews: anon can submit (pending) and read approved only;
// only Admin/Manager can approve; anon never reads the table directly.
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
const submit = (...args) => sql('select public.submit_customer_review($1,$2,$3,$4,$5,$6) as r', args)
const publicReviews = async () => (await sql('select public.get_public_reviews(10) as r'))[0].r
const rejects = async (fn, pattern, text) => { await assert.rejects(fn, pattern); pass(text) }

try {
  await sql("insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')", [admin, staff])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set must_change_password=false,active=true where id=$1", [staff])

  await as(null, 'anon')
  const first = (await submit('  Asha   M ', 5, 'Huduma nzuri sana, mzigo ulifika salama.', 'Dar es Salaam', 'sw', 'qr'))[0].r
  assert.equal(first.status, 'pending'); pass('anon submits a review as pending')
  await submit('John', 3, 'Okay service, a little slow.', null, 'en', 'web')

  assert.equal((await publicReviews()).count, 0); pass('pending reviews are not public')
  await rejects(() => sql('select * from public.customer_reviews'), /permission denied/, 'anon cannot read the table')
  await rejects(() => sql("update public.customer_reviews set status='approved'"), /permission denied/, 'anon cannot approve directly')
  await rejects(() => submit('A', 5, 'Great service!', null, 'en', 'web'), /name/, 'short name rejected')
  await rejects(() => submit('Ali', 6, 'Great service!', null, 'en', 'web'), /rating/, 'rating above 5 rejected')
  await rejects(() => submit('Ali', 5, 'see https://spam.example', null, 'en', 'web'), /Links/, 'links rejected')
  await rejects(() => submit('Ali', 5, 'Huduma nzuri sana, mzigo ulifika salama.', null, 'sw', 'web'), /already/, 'duplicate text rejected')
  await rejects(() => sql("select public.moderate_customer_review($1,'approved')", [first.id]), /permission denied/, 'anon cannot moderate')

  await as(staff, 'authenticated')
  assert.equal((await sql('select count(*)::int as n from public.customer_reviews'))[0].n, 2); pass('staff can list reviews')
  await rejects(() => sql("select public.moderate_customer_review($1,'approved')", [first.id]), /Admin or Manager/, 'operations staff cannot approve')

  await as(admin, 'authenticated')
  const approved = (await sql("select (public.moderate_customer_review($1,'approved')).*", [first.id]))[0]
  assert.equal(approved.status, 'approved'); assert.equal(approved.reviewed_by, admin); pass('admin approves with reviewer recorded')

  await as(null, 'anon')
  const pub = await publicReviews()
  assert.equal(pub.count, 1); assert.equal(Number(pub.average), 5)
  assert.deepEqual(Object.keys(pub.reviews[0]).sort(), ['comment', 'date', 'location', 'name', 'rating'])
  assert.equal(pub.reviews[0].name, 'Asha M'); pass('approved review is public with safe fields only')

  await as(admin, 'authenticated')
  await sql("select public.moderate_customer_review($1,'hidden')", [first.id])
  await as(null, 'anon')
  assert.equal((await publicReviews()).count, 0); pass('hidden review leaves the website')

  console.log(`customer reviews: ${checks} checks passed`)
} finally {
  await db.close()
}
