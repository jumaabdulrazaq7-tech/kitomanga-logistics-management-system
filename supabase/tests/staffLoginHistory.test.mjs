import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'

const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
const staff = '33333333-3333-3333-3333-333333333333'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const actor = async id => sql("select set_config('request.jwt.claim.sub', $1, false)", [id])

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@test.test'),($2,'staff@test.test')`, [admin, staff])
  await sql("update public.staff_profiles set role='Admin',name='Admin User',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set name='Staff User',must_change_password=false,active=true where id=$1", [staff])

  await actor(staff)
  await db.exec('set role authenticated')
  await sql("select public.record_staff_session_event('LOGIN', 'Mozilla/5.0 Chrome/120')")
  await sql("select public.record_staff_session_event('LOGOUT', null)")
  await assert.rejects(() => sql("select public.record_staff_session_event('HACK', null)"), /Unsupported/)
  await assert.rejects(() => sql("insert into public.staff_login_events(staff_id,staff_name,event) values($1,'Fake','LOGIN')", [admin]), /permission denied/)
  assert.equal((await sql('select * from public.staff_login_events')).length, 0)
  await db.exec('reset role')
  pass('staff record their own login and logout but cannot write or read the history directly')

  await actor(admin)
  await db.exec('set role authenticated')
  const rows = await sql('select staff_id, staff_name, event from public.staff_login_events order by id')
  assert.deepEqual(rows.map(row => [row.staff_id, row.staff_name, row.event]), [[staff, 'Staff User', 'LOGIN'], [staff, 'Staff User', 'LOGOUT']])
  await db.exec('reset role')
  pass('admins read who logged in and out, with names taken from the server')

  await actor('')
  await db.exec('set role anon')
  await assert.rejects(() => sql("select public.record_staff_session_event('LOGIN', null)"), /permission denied/)
  await db.exec('reset role')
  pass('anonymous callers cannot record session events')
  console.log(`SUCCESS: ${checks} PostgreSQL login history checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
