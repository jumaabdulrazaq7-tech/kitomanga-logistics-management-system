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
  // Requests run as the demo administrator unless a test signs in someone else.
  let actor = ADMIN_ID
  let grants = []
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
    await q("select set_config('request.jwt.claim.sub', $1, false)", [actor])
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
      else if (op === 'gte' || op === 'lte') { values.push(val); where.push(`${col} ${op === 'gte' ? '>=' : '<='} $${values.length}`) }
      else if (op === 'ilike') { values.push(val.replace(/\*/g, '%')); where.push(`${col}::text ilike $${values.length}`) }
      else if (op === 'in') { values.push(val.replace(/^\(|\)$/g, '').split(',').map(v => v.replace(/^"|"$/g, ''))); where.push(`${col}::text = any($${values.length}::text[])`) }
      else if (op === 'is') { where.push(`${col} is ${val === 'null' ? 'null' : val === 'true' ? 'true' : 'false'}`) }
    }
    return { where: where.length ? `where ${where.join(' and ')}` : '', values }
  }

  // child table -> parent table -> foreign key column, for embedded selects like payment_records?select=*,payment_attachments(*)
  const foreignKeys = new Map()
  for (const row of await q(`select child.relname as child, parent.relname as parent, attribute.attname as column
      from pg_constraint constraint_row
      join pg_class child on child.oid = constraint_row.conrelid
      join pg_class parent on parent.oid = constraint_row.confrelid
      join pg_namespace ns on ns.oid = child.relnamespace and ns.nspname = 'public'
      join pg_attribute attribute on attribute.attrelid = child.oid and attribute.attnum = constraint_row.conkey[1]
      where constraint_row.contype = 'f' and array_length(constraint_row.conkey, 1) = 1`)) {
    foreignKeys.set(`${row.child}->${row.parent}`, row.column)
  }

  function selectList(table, select = '*') {
    const parts = []; let depth = 0; let cur = ''
    for (const ch of select) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = '' } else cur += ch }
    if (cur.trim()) parts.push(cur.trim())
    const fk = table.replace(/s$/, '') + '_id'
    return parts.map(part => {
      const m = /^([a-z_]+)\((.*)\)$/.exec(part)
      if (!m) return part === '*' ? 't.*' : `t.${ident(part)}`
      const column = foreignKeys.get(`${m[1]}->${table}`) ?? fk
      return `coalesce((select jsonb_agg(to_jsonb(r)) from public.${ident(m[1])} r where r.${ident(column)} = t.id), '[]'::jsonb) as ${ident(m[1])}`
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
      // PostgREST turns a JSON array into a Postgres array for array parameters (e.g. text[]).
      const isArrayParam = n => match.types[match.proargnames.indexOf(n)]?.endsWith('[]')
      const values = names.map(n => { const v = args[n]; return Array.isArray(v) && isArrayParam(n) ? v : v !== null && typeof v === 'object' ? JSON.stringify(v) : v })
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
      // Supabase Auth's OAuth 2.1 server, as the consent page and the Work with AI screen use it.
      const consent = /^\/auth\/v1\/oauth\/authorizations\/([\w-]+)(\/consent)?$/.exec(u.pathname)
      if (consent) {
        const callback = { 'demo-claude': 'https://claude.ai/api/mcp/auth_callback', 'demo-chatgpt': 'https://chatgpt.com/connector/oauth/demo_1', 'demo-other': 'https://claude.ai.evil.test/callback' }[consent[1]]
        if (!callback) return { status: 404, body: { code: 404, error_code: 'oauth_authorization_not_found', msg: 'authorization not found' } }
        const name = consent[1] === 'demo-chatgpt' ? 'ChatGPT' : 'Claude'
        if (!consent[2]) return { status: 200, body: { authorization_id: consent[1], redirect_uri: callback, client: { id: `client-${name}`, name, uri: '', logo_uri: '' }, user: { id: ADMIN_ID, email: ADMIN_EMAIL }, scope: 'email' } }
        if (body?.action === 'approve') grants = [...grants, { client: { id: `client-${name}`, name, uri: '', logo_uri: '' }, scopes: ['email'], granted_at: new Date().toISOString() }]
        return { status: 200, body: { redirect_url: `${callback}?${body?.action === 'approve' ? 'code=demo-code' : 'error=access_denied'}` } }
      }
      if (u.pathname === '/auth/v1/user/oauth/grants') {
        if (method === 'DELETE') { grants = grants.filter(grant => grant.client.id !== u.searchParams.get('client_id')); return { status: 204, body: null } }
        return { status: 200, body: grants }
      }
      if (u.pathname === '/auth/v1/user') return { status: 200, body: { id: ADMIN_ID, email: ADMIN_EMAIL, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } }
      if (u.pathname === '/auth/v1/token') return { status: 200, body: { access_token: fakeJwt(), refresh_token: 'local-refresh', expires_in: 3600, token_type: 'bearer', user: { id: ADMIN_ID, email: ADMIN_EMAIL, aud: 'authenticated' } } }
      if (u.pathname === '/auth/v1/logout') return { status: 204, body: null }
      return { status: 404, body: { message: `not emulated: ${method} ${u.pathname}` } }
    } catch (error) {
      return { status: 400, body: { code: error.code ?? 'P0001', message: error.message, details: error.detail ?? null, hint: null } }
    }
  }

  // ---- Storage and the document Edge Functions (binary bodies) ----
  const files = new Map() // "<bucket>/<path>" -> { bytes, contentType }
  const sentEmails = []

  function multipartFile(buffer, contentType) {
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType ?? '')
    if (!boundary) return buffer
    const marker = Buffer.from(`--${boundary[1] ?? boundary[2]}`)
    let start = buffer.indexOf(marker)
    while (start !== -1) {
      const next = buffer.indexOf(marker, start + marker.length)
      if (next === -1) break
      const part = buffer.subarray(start + marker.length, next)
      const headerEnd = part.indexOf('\r\n\r\n')
      const headers = part.subarray(0, headerEnd).toString()
      if (/filename=|name=""/.test(headers) || !/name="cacheControl"/.test(headers) && /Content-Type/i.test(headers)) {
        return part.subarray(headerEnd + 4, part.length - 2)
      }
      start = next
    }
    return buffer
  }

  async function handleBinary(method, url, headers, buffer) {
    const u = new URL(url)
    const objectPath = /^\/storage\/v1\/object\/(?:authenticated\/|sign\/|public\/)?([^/]+)\/(.+)$/.exec(u.pathname)
    if (u.pathname.startsWith('/storage/v1/object/sign/') && objectPath) {
      return { status: 200, json: { signedURL: `/object/sign/${objectPath[1]}/${objectPath[2]}?token=local-signed` } }
    }
    if (u.pathname.startsWith('/storage/v1/object/') && method === 'POST' && objectPath && !u.pathname.includes('/authenticated/')) {
      const [, bucket, name] = objectPath
      const key = `${bucket}/${decodeURIComponent(name)}`
      if (files.has(key)) return { status: 409, json: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } }
      const bytes = multipartFile(buffer ?? Buffer.alloc(0), headers['content-type'])
      files.set(key, { bytes, contentType: headers['content-type'] })
      await q('insert into storage.objects(bucket_id, name, owner) values ($1, $2, $3)', [bucket, decodeURIComponent(name), ADMIN_ID])
      return { status: 200, json: { Key: key, Id: randomUUID() } }
    }
    if (u.pathname.startsWith('/storage/v1/object/') && method === 'GET' && objectPath) {
      const file = files.get(`${objectPath[1]}/${decodeURIComponent(objectPath[2])}`)
      return file ? { status: 200, bytes: file.bytes, contentType: 'application/octet-stream' } : { status: 404, json: { message: 'Object not found' } }
    }
    if (u.pathname.startsWith('/storage/v1/object/') && method === 'DELETE') {
      const bucket = u.pathname.split('/').pop()
      const body = buffer?.length ? JSON.parse(buffer.toString()) : {}
      for (const name of body.prefixes ?? []) files.delete(`${bucket}/${name}`)
      return { status: 200, json: [] }
    }
    if (u.pathname === '/functions/v1/shared-document') {
      const body = buffer?.length ? JSON.parse(buffer.toString()) : {}
      const [row] = await q('select public.open_document_share($1) as r', [body.token ?? ''])
      const share = row.r
      if (!share.ok) {
        const messages = { NOT_FOUND: 'This document link is not valid.', EXPIRED: 'This document link has expired. Ask us for a new one.', REVOKED: 'This document link has been withdrawn. Ask us for a new one.' }
        return { status: share.reason === 'NOT_FOUND' ? 404 : 410, json: { error: messages[share.reason], reason: share.reason } }
      }
      if (share.payload) return { status: 200, json: { payload: share.payload, fileName: share.file_name, number: share.document_number, type: share.document_type, expiresAt: share.expires_at, companyName: share.company_name } }
      const file = files.get(`shared-documents/${share.storage_path}`)
      if (!file) return { status: 502, json: { error: 'The document could not be loaded.' } }
      return {
        status: 200, bytes: file.bytes, contentType: 'application/pdf',
        headers: {
          'content-disposition': `inline; filename="${share.file_name}"`,
          'x-document-number': encodeURIComponent(share.document_number), 'x-document-type': share.document_type,
          'x-document-expires': share.expires_at, 'x-company-name': encodeURIComponent(share.company_name ?? ''),
          'access-control-expose-headers': 'Content-Disposition, X-Document-Number, X-Document-Type, X-Document-Expires, X-Company-Name',
        },
      }
    }
    if (u.pathname === '/functions/v1/send-document-email') {
      const body = JSON.parse(buffer?.toString() || '{}')
      const [share] = await q('select * from public.document_shares where id::text = $1', [body.shareId ?? ''])
      if (!share || share.channel !== 'EMAIL' || share.recipient?.toLowerCase() !== String(body.to).toLowerCase()) return { status: 400, json: { error: 'This share is not valid any more. Share the document again.' } }
      const file = files.get(`shared-documents/${share.storage_path}`)
      sentEmails.push({ to: body.to, subject: body.subject, message: body.message, attachment: share.file_name, bytes: file?.bytes.length ?? 0 })
      await q('select public.record_document_share_email($1::uuid, true, null, $2::uuid)', [share.id, ADMIN_ID])
      return { status: 200, json: { success: true } }
    }
    return null
  }

  /** Runs `fn` as the signed-in admin, in turn with the page's own requests. */
  const seed = fn => { const run = queue.then(() => asAdmin(fn)); queue = run.catch(() => {}); return run }

  return { db, q, seed, signInAs: id => { actor = id }, handle, handleBinary, sentEmails, files, close: () => db.close() }
}
