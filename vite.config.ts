import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

// Vite config — https://vitejs.dev/config/
// KITOMANGA LOGISTICS Management System. This is an internal staff app, so
// the production build ships a robots.txt that keeps it out of search engines.
// The Vercel Marketplace Supabase integration provides NEXT_PUBLIC_* names.
// Map only the two browser-safe values (URL + publishable key) onto the VITE_*
// names the app reads. Server secrets (service role, Postgres) are never mapped.
const PUBLIC_ENV_ALIASES: Array<[string, string[]]> = [
  ['VITE_SUPABASE_URL', ['NEXT_PUBLIC_SUPABASE_URL']],
  ['VITE_SUPABASE_PUBLISHABLE_KEY', ['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']],
]
for (const [target, sources] of PUBLIC_ENV_ALIASES) {
  if (process.env[target]) continue
  const value = sources.map((s) => process.env[s]).find(Boolean)
  if (value) process.env[target] = value
}

export default defineConfig(({ mode }) => {
  const emitSourcemaps = mode === 'development'

  return {
    base: '/',
    build: {
      sourcemap: emitSourcemaps ? 'inline' : false,
      minify: !emitSourcemaps,
    },
    plugins: [react(), tailwindcss(), noIndexRobots()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
      dedupe: ['react', 'react-dom'],
    },
    server: {
      host: '0.0.0.0',
      port: parseInt(process.env.PORT || '5173'),
    },
    preview: {
      host: '0.0.0.0',
      port: parseInt(process.env.PORT || '4173'),
    },
  }
})

/** Emits a robots.txt that disallows all crawling (internal app). */
function noIndexRobots(): Plugin {
  const robotsTxt = 'User-agent: *\nDisallow: /\n'
  return {
    name: 'kml-noindex-robots',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/robots.txt') return next()
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(robotsTxt)
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt })
    },
  }
}
