import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261228210000_account_entries: Dr / Cr entries typed on an account always
// have both sides, and land in Expenses / other income when they belong there.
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
const post = async (debit, credit, amount, currency = 'USD', key = randomUUID(), details = 'Synthetic entry', date = '2026-12-20') =>
  (await sql('select * from public.post_account_entry($1,$2,$3,$4,$5::date,$6,$7::uuid)', [debit, credit, amount, currency, date, details, key]))[0]
const lines = async id => (await sql(`select a.code, l.debit::float8 as debit, l.credit::float8 as credit, l.original_debit::float8 as od, l.original_credit::float8 as oc
  from public.journal_lines l join public.accounting_accounts a on a.id = l.account_id where l.journal_entry_id = $1 order by l.debit desc`, [id]))

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set name='Asha Admin', role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set name='Salim Staff', role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])
  await sql(`insert into public.exchange_rates(rate_date,base_currency,usd_to_tzs,usd_to_aed,source,updated_by) values('2026-12-10','USD',2500,3.6725,'MANUAL',$1)`, [admin])
  await as(admin, 'authenticated')

  const key = randomUUID()
  const capital = await post('1010', '3000', 500000, 'TZS', key)
  assert.equal(capital.status, 'POSTED')
  assert.equal(capital.reference_type, 'MANUAL')
  assert.deepEqual(await lines(capital.id), [
    { code: '1010', debit: 200, credit: 0, od: 500000, oc: 0 }, { code: '3000', debit: 0, credit: 200, od: 0, oc: 500000 },
  ])
  pass('one entry debits one account and credits the other, at the rate of its date')

  assert.equal((await post('1010', '3000', 500000, 'TZS', key)).id, capital.id)
  await assert.rejects(() => post('1010', '3000', 400000, 'TZS', key), /different account entry/)
  await assert.rejects(() => post('3000', '1010', 500000, 'TZS', key), /different account entry/)
  pass('sending the same entry twice posts it once')

  const rent = await post('5000', '1000', 30)
  assert.equal(rent.reference_type, 'EXPENSE')
  const [expense] = await sql('select category, amount::float8 as amount, payment_method, status from public.expenses where accounting_journal_entry_id = $1', [rent.id])
  assert.deepEqual(expense, { category: 'Office Rent', amount: 30, payment_method: 'Cash', status: 'POSTED' })
  const income = await post('1010', '4030', 45)
  assert.equal(income.reference_type, 'OTHER_INCOME')
  assert.equal((await sql('select count(*)::int as n from public.other_income where accounting_journal_entry_id = $1', [income.id]))[0].n, 1)
  pass('an expense paid from cash and an income received also show in Expenses and other income')

  await assert.rejects(() => post('1010', '1100', 10), /does not take direct entries/)
  await assert.rejects(() => post('1010', '4000', 10), /does not take direct entries/)
  await assert.rejects(() => post('1010', '1010', 10), /must be different/)
  await assert.rejects(() => post('1010', '9999', 10), /active account/)
  await assert.rejects(() => post('1010', '3000', 0), /greater than zero/)
  await assert.rejects(() => post('1010', '3000', 1, 'TZS'), /too small/)
  await assert.rejects(() => post('1010', '3000', 10, 'USD', randomUUID(), ' '), /details are required/)
  await assert.rejects(() => post('1010', '3000', 9000, 'TZS', randomUUID(), 'Old', '2026-12-01'), /no exchange rate for TZS/)
  pass('customer balances, cargo revenue and incomplete entries are refused')

  await sql(`select public.void_accounting_entry($1, 'Typed twice')`, [capital.id])
  const [trial] = await sql('select sum(debit)::float8 as debit, sum(credit)::float8 as credit from public.accounting_trial_balance')
  assert.deepEqual(trial, { debit: 75, credit: 75 })
  pass('an entry can be voided and the books stay balanced')

  await as(staff, 'authenticated')
  await assert.rejects(() => post('1010', '3000', 10), /Manager or Admin/)
  await as(null, 'anon')
  await assert.rejects(() => post('1010', '3000', 10), /permission denied/)
  pass('only Managers and Admins can post an entry')

  console.log(`SUCCESS: ${checks} account entry checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
