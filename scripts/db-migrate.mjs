// Applies supabase/migrations/*.sql to the production database during a
// Vercel production build. Opt-in: runs only when KML_RUN_MIGRATIONS=1 and
// VERCEL_ENV=production, using the POSTGRES_URL_NON_POOLING value that the
// Vercel Supabase integration provides. Already-applied migrations (rows in
// supabase_migrations.schema_migrations) are skipped, so re-running is safe.
// Each migration runs in its own transaction; the build stops on the first error.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(root, 'supabase/migrations')

if (process.env.KML_RUN_MIGRATIONS !== '1' || process.env.VERCEL_ENV !== 'production') {
  console.log('[db-migrate] skipped (set KML_RUN_MIGRATIONS=1 on a production build to apply migrations)')
  process.exit(0)
}

const raw = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL
if (!raw) {
  console.error('[db-migrate] POSTGRES_URL_NON_POOLING is not set')
  process.exit(1)
}
const url = new URL(raw)
url.searchParams.delete('sslmode')
url.searchParams.delete('supa')

const client = new pg.Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } })
await client.connect()

async function appliedVersions() {
  const { rows } = await client.query("select to_regclass('supabase_migrations.schema_migrations') is not null as ok")
  if (!rows[0].ok) return new Set()
  const res = await client.query('select version from supabase_migrations.schema_migrations')
  return new Set(res.rows.map((r) => r.version))
}

const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
let applied = 0
try {
  for (const file of files) {
    const version = file.split('_')[0]
    if ((await appliedVersions()).has(version)) {
      console.log(`[db-migrate] skip   ${file}`)
      continue
    }
    const sql = await fs.readFile(path.join(dir, file), 'utf8')
    const ownTransaction = /^\s*begin\s*;/im.test(sql)
    console.log(`[db-migrate] apply  ${file}`)
    try {
      if (ownTransaction) {
        await client.query(sql)
      } else {
        await client.query('begin')
        await client.query(sql)
        await client.query('commit')
      }
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw new Error(`${file}: ${error.message}`)
    }
    applied++
  }
  console.log(`[db-migrate] done: ${applied} applied, ${files.length - applied} already present`)
} catch (error) {
  console.error(`[db-migrate] FAILED ${error.message}`)
  process.exitCode = 1
} finally {
  await client.end()
}
