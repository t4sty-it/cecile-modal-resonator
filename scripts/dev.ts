// Dev loop: rebuilds on every change under src/ and serves the module to
// Cécile, which imports it with `#import http://localhost:<port> as <alias>`
// (the first free port from 5174, printed at start).
// Running the import again loads the new code into the patch.
import { $ } from 'bun'
import { watch } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const port = Number(process.env.PORT ?? 5174)

const headers = {
  // Cécile runs on another origin, and must always get the latest build
  'Access-Control-Allow-Origin': '*',
  // Chrome's preflight for a public site reading from localhost
  'Access-Control-Allow-Private-Network': 'true',
  'Cache-Control': 'no-store',
}

async function build() {
  const result = await $`bun run build`.cwd(root).nothrow().quiet()
  const time = new Date().toLocaleTimeString()
  if (result.exitCode == 0) console.log(`${time} built, run the #import again in Cécile to reload`)
  else console.error(`${time} build failed:\n${result.stderr}`)
}

const packageJson = () => Bun.file(join(root, 'package.json')).json()

// only what Cécile asks for: package.json and the manifest's main file
async function servable(path: string): Promise<boolean> {
  return path == 'package.json' || path == (await packageJson()).cecile?.main
}

await build()

let timer: ReturnType<typeof setTimeout> | undefined
watch(join(root, 'src'), { recursive: true }, (_event, file) => {
  if (file?.endsWith('.test.ts')) return
  clearTimeout(timer)
  timer = setTimeout(build, 100)
})

async function handle(req: Request): Promise<Response> {
  if (req.method == 'OPTIONS')
    return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'GET' } })

  const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '')
  const file = Bun.file(join(root, path))
  if (!(await servable(path)) || !(await file.exists()))
    return new Response('Not found', { status: 404, headers })
  return new Response(file, { headers })
}

const inUse = (e: unknown) => (e as { code?: string })?.code == 'EADDRINUSE'

// `localhost` is both 127.0.0.1 and ::1, and browsers try ::1 first: listen
// on both, or another module's dev server on the other one would answer
// `#import http://localhost:<port>` instead of this one. False if the port is
// taken on either.
function listen(port: number): boolean {
  const servers = []
  for (const hostname of ['127.0.0.1', '::1']) {
    try {
      servers.push(Bun.serve({ hostname, port, fetch: handle }))
    } catch (e) {
      // a machine without IPv6 only has 127.0.0.1
      if (hostname == '::1' && !inUse(e)) break
      servers.forEach(s => s.stop(true))
      if (inUse(e)) return false
      throw e
    }
  }
  return true
}

// an explicit PORT or nothing; otherwise the first free one from 5174, so
// several modules can be served at once
const candidates = process.env.PORT ? [port] : Array.from({ length: 20 }, (_, i) => port + i)
const served = candidates.find(listen)
if (served === undefined) {
  console.error(process.env.PORT
    ? `port ${port} is already in use on localhost: pick another with PORT=…`
    : `ports ${port}-${port + 19} are all in use on localhost: pick one with PORT=…`)
  process.exit(1)
}

// a valid alias: the package name without scope, as a Cécile identifier
const alias = String((await packageJson()).name).split('/').at(-1)!
  .replace(/^cecile-/, '').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^(?=\d)/, '_')
console.log(`serving on http://localhost:${served}, import it in Cécile with:\n  #import http://localhost:${served} as ${alias}`)
