// Local, offline stand-in for the Supabase HTTP APIs, used only for automated
// browser testing. It runs every real migration in PGlite (in-memory
// PostgreSQL) and answers the subset of PostgREST / Auth / Functions calls the
// app makes, executing each query as the signed-in `authenticated` user so
// Row Level Security and the real RPCs are exercised. It is NOT a production
// backend and never talks to any hosted database. All data is synthetic.
import { database } from '../../supabase/tests/helpers/localPostgres.mjs'
import { randomUUID } from 'node:crypto'

export const ADMIN_ID = '11111111-1111-1111-1111-111111111111'
export const ADMIN_EMAIL = 'admin@example.test'

const b64url = value => Buffer.from(JSON.stringify(value)).toString('base64url')
export function fakeJwt(sub = ADMIN_ID) {
  const now = Math.floor(Date.now() / 1000)
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub, email: ADMIN_EMAIL, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 })}.local-test-signature`
}

export async function createBackend() {
  const db = await database()
  const q = async (text, params = []) => (await db.query(text, params)).rows

  // ---- synthetic seed data (no real customers, prices or company details) ----
  await q(`insert into auth.users(id,email) values($1,$2)`, [ADMIN_ID, ADMIN_EMAIL])
  await q(`update public.staff_profiles set role='Admin', name='Demo Administrator', initials='DA', must_change_password=false, active=true where id=$1`, [ADMIN_ID])
  await q(`insert into public.shipping_rates(shipping_method,pricing_unit,rate,currency,effective_from,is_active,updated_by)
           values('Air Cargo','KG',10,'USD',current_date,true,$1),('Sea Cargo','CBM',300,'USD',current_date,true,$1)`, [ADMIN_ID]).catch(e => console.warn('[seed] rates:', e.message))
  await q(`insert into public.exchange_rates(rate_date,base_currency,usd_to_tzs,usd_to_aed,source,updated_by)
           values(current_date,'USD',2600,3.6725,'MANUAL',$1)`, [ADMIN_ID]).catch(e => console.warn('[seed] fx:', e.message))
  await asAdmin(async () => {
    for (const [id, name, company, phone, city] of [
      ['cus-demo-1', 'Demo Customer One', 'Sample Traders', '+255 700 000 001', 'Dar es Salaam'],
      ['cus-demo-2', 'Demo Customer Two', 'Example Imports', '+255 700 000 002', 'Arusha'],
    ]) {
      await q(`insert into public.customers(id,name,company,phone,email,address,city,created_at,updated_at)
               values($1,$2,$3,$4,'',' ',$5,current_date::text,current_date::text)`, [id, name, company, phone, city])
    }
    const body = (customerId, name, weight) => ({
      status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
      customerId, origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
      description: 'Synthetic sample cargo', weightKg: weight, volumeCbm: 0, pcs: 3, shippingRate: 'USD 10 / KG',
      baseRate: weight * 10, otherCharges: 0, discount: 0, totalAmount: weight * 10, currency: 'USD',
      customerNameSnapshot: name, customerPhoneSnapshot: '+255 700 000 001', customerEmailSnapshot: '',
      pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
      baseCurrency: 'USD', baseAmountUsd: weight * 10, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: weight * 10,
      notes: '', createdBy: ADMIN_EMAIL,
    })
    const items = [{ itemNumber: 1, description: 'Carton of spare parts', quantity: 2, unit: 'BOX', sortOrder: 0 }, { itemNumber: 2, description: 'Bag of textiles', quantity: 1, unit: 'PCS', sortOrder: 1 }]
    const s1 = (await q('select public.create_shipment($1::uuid,$2::jsonb,$3::jsonb) r', [randomUUID(), JSON.stringify(body('cus-demo-1', 'Demo Customer One', 42)), JSON.stringify(items)]))[0].r
    await q('select public.create_shipment($1::uuid,$2::jsonb,$3::jsonb) r', [randomUUID(), JSON.stringify(body('cus-demo-2', 'Demo Customer Two', 15)), JSON.stringify(items)])
    await q(`select public.record_payment($1, 150, 'USD', 'Cash', current_date, 'Synthetic deposit', $2::uuid)`, [s1.shipment.id, randomUUID()])
  })

  async function asAdmin(fn) {
    await db.exec('reset role')
    await q("select set_config('request.jwt.claim.sub', $1, false)", [ADMIN_ID])
    await db.exec('set role authenticated')
    try { return await fn() } finally { await db.exec('reset role') }
  }

  const ident = name => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Bad identifier ${name}`)
    return `"${name}"`
  }

  function parseFilters(params) {
    const where = []; const values = []
    for (const [key, raw] of params) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(key)) continue
      const [op, ...rest] = raw.split('.'); const val = rest.join('.')
      const col = ident(key)
      if (op === 'eq') { values.push(val); where.push(`${col}::text = $${values.length}`) }
      else if (op === 'neq') { values.push(val); where.push(`${col}::text <> $${values.length}`) }
      else if (op === 'ilike') { values.push(val.replace(/\*/g, '%')); where.push(`${col}::text ilike $${values.length}`) }
      else if (op === 'in') { values.push(val.replace(/^\(|\)$/g, '').split(',').map(v => v.replace(/^"|"$/g, ''))); where.push(`${col}::text = any($${values.length}::text[])`) }
      else if (op === 'is') { where.push(`${col} is ${val === 'null' ? 'null' : val === 'true' ? 'true' : 'false'}`) }
    }
    return { where: where.length ? `where ${where.join(' and ')}` : '', values }
  }

  function selectList(table, select = '*') {
    const parts = []; let depth = 0; let cur = ''
    for (const ch of select) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = '' } else cur += ch }
    if (cur.trim()) parts.push(cur.trim())
    const fk = table.replace(/s$/, '') + '_id'
    return parts.map(part => {
      const m = /^([a-z_]+)\((.*)\)$/.exec(part)
      if (!m) return part === '*' ? 't.*' : `t.${ident(part)}`
      return `coalesce((select jsonb_agg(to_jsonb(r)) from public.${ident(m[1])} r where r.${ident(fk)} = t.id), '[]'::jsonb) as ${ident(m[1])}`
    }).join(', ')
  }

  async function rest(method, path, params, body, wantsObject, returnRows) {
    const table = path
    if (table.startsWith('rpc/')) {
      const fn = table.slice(4)
      const args = body ?? {}
      const meta = (await q(`select p.proargnames, array(select format_type(t, null) from unnest(p.proargtypes) t) as types, format_type(p.prorettype, null) as rettype, p.proretset
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1 order by p.pronargs desc`, [fn]))
      const match = meta.find(m => Object.keys(args).every(k => (m.proargnames ?? []).includes(k))) ?? meta[0]
      if (!match) return { status: 404, body: { message: `function ${fn} not found` } }
      const names = Object.keys(args)
      const values = names.map(n => { const v = args[n]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v })
      const call = names.map((n, i) => `${ident(n)} => $${i + 1}::${match.types[match.proargnames.indexOf(n)]}`).join(', ')
      const rows = await asAdmin(() => q(`select * from public.${ident(fn)}(${call})`, values))
      const scalar = rows.length && Object.keys(rows[0]).length === 1 && Object.keys(rows[0])[0] === fn
      return { status: 200, body: scalar ? rows[0][fn] : (match.proretset || match.rettype === 'record' ? rows : rows[0] ?? null) }
    }
    const t = `public.${ident(table)}`
    const { where, values } = parseFilters(params)
    if (method === 'GET' || method === 'HEAD') {
      const order = params.get('order')
      const orderSql = order ? 'order by ' + order.split(',').map(o => { const [c, dir] = o.split('.'); return `t.${ident(c)} ${dir === 'desc' ? 'desc' : 'asc'}` }).join(', ') : ''
      const limit = params.get('limit') ? `limit ${Number(params.get('limit'))}` : ''
      const offset = params.get('offset') ? `offset ${Number(params.get('offset'))}` : ''
      const rows = await asAdmin(() => q(`select ${selectList(table, params.get('select') ?? '*')} from ${t} t ${where.replace(/"(\w+)"/g, 't."$1"')} ${orderSql} ${limit} ${offset}`, values))
      return single(rows, wantsObject)
    }
    if (method === 'POST') {
      const list = Array.isArray(body) ? body : [body]
      const out = []
      for (const row of list) out.push(...await asAdmin(() => q(`insert into ${t} select * from jsonb_populate_record(null::${t}, $1::jsonb) returning *`, [JSON.stringify(withDefaults(row))])))
      return single(out, wantsObject, returnRows)
    }
    if (method === 'PATCH') {
      const cols = Object.keys(body ?? {}).map(ident)
      if (!cols.length) return { status: 400, body: { message: 'empty patch' } }
      const n = values.length + 1
      const rows = await asAdmin(() => q(`update ${t} set (${cols.join(',')}) = (select ${cols.join(',')} from jsonb_populate_record(null::${t}, $${n}::jsonb)) ${where} returning *`, [...values, JSON.stringify(body)]))
      return single(rows, wantsObject, returnRows)
    }
    if (method === 'DELETE') {
      const rows = await asAdmin(() => q(`delete from ${t} ${where} returning *`, values))
      return single(rows, wantsObject, returnRows)
    }
    return { status: 405, body: { message: 'unsupported' } }
  }

  // jsonb_populate_record leaves omitted columns NULL; drop them so table defaults apply.
  function withDefaults(row) { return Object.fromEntries(Object.entries(row ?? {}).filter(([, v]) => v !== undefined)) }

  function single(rows, wantsObject, returnRows = true) {
    if (!wantsObject) return { status: returnRows ? 200 : 204, body: returnRows ? rows : null }
    if (rows.length !== 1) return { status: 406, body: { code: 'PGRST116', message: `JSON object requested, multiple (or no) rows returned (${rows.length})` } }
    return { status: 200, body: rows[0] }
  }

  // PGlite has one connection and each request switches role/JWT claim, so
  // requests are processed strictly one at a time.
  let queue = Promise.resolve()
  function handle(method, url, headers, rawBody) {
    const run = queue.then(() => handleOne(method, url, headers, rawBody))
    queue = run.catch(() => {})
    return run
  }

  async function handleOne(method, url, headers, rawBody) {
    const u = new URL(url)
    const body = rawBody ? JSON.parse(rawBody) : undefined
    try {
      if (u.pathname.startsWith('/rest/v1/')) {
        const accept = headers['accept'] || ''
        const prefer = headers['prefer'] || ''
        const res = await rest(method, u.pathname.slice('/rest/v1/'.length), u.searchParams, body, accept.includes('vnd.pgrst.object'), !prefer.includes('return=minimal'))
        if (res.status === 406 && accept.includes('vnd.pgrst.object') && headers['x-maybe-single'] !== undefined) return { status: 200, body: null }
        return res
      }
      if (u.pathname === '/functions/v1/staff-login') {
        if (body?.action === 'request-reset') return { status: 200, body: { success: true } }
        const ok = body?.identifier === ADMIN_EMAIL || body?.identifier === 'admin'
        if (!ok || body?.password !== 'Demo-Passw0rd!') return { status: 401, body: { error: 'Invalid email/username or password.' } }
        return { status: 200, body: { access_token: fakeJwt(), refresh_token: 'local-refresh', expires_in: 3600, token_type: 'bearer' } }
      }
      if (u.pathname === '/auth/v1/user') return { status: 200, body: { id: ADMIN_ID, email: ADMIN_EMAIL, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } }
      if (u.pathname === '/auth/v1/token') return { status: 200, body: { access_token: fakeJwt(), refresh_token: 'local-refresh', expires_in: 3600, token_type: 'bearer', user: { id: ADMIN_ID, email: ADMIN_EMAIL, aud: 'authenticated' } } }
      if (u.pathname === '/auth/v1/logout') return { status: 204, body: null }
      return { status: 404, body: { message: `not emulated: ${method} ${u.pathname}` } }
    } catch (error) {
      return { status: 400, body: { code: error.code ?? 'P0001', message: error.message, details: error.detail ?? null, hint: null } }
    }
  }

  return { db, q, handle, close: () => db.close() }
}
