// Backend entry of the app. It runs no LibreChat code itself: it starts the programs LibreChat needs and
// LibreChat's own server as child processes, and passes the page's requests on.
//
//   page (http://acde.local) -> this backend (listen(PORT): a unix socket made by the runtime)
//                            -> LibreChat's server (Express, run by the same Bun) on 127.0.0.1:<free port>
//                                 -> MongoDB            installed on the machine, address in settings.json
//                                 -> Meilisearch        bundled, on 127.0.0.1:<free port>
//                                 -> demo model service bundled (src/mock-llm.js), on 127.0.0.1:<free port>
//
// Nothing is written into the install directory: settings, keys, LibreChat's configuration, uploads, logs
// and the search index all live in ACDE_APP_DATA.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect, createServer as createNetServer, type Socket } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { handleFeature } from './features'
import { checkMongoUri, cleanService, librechatConfig, loadSecrets, loadSettings, mongoTarget, redactMongoUri, saveSettings, DEMO_ENDPOINT, DEMO_MODELS, type ModelService, type Settings } from './settings'

const HERE = import.meta.dir
const ROOT = join(HERE, '..')
const LC = join(ROOT, 'vendor', 'librechat')
const DIST = join(LC, 'client', 'dist')
const MEILI_BIN = join(ROOT, 'vendor', 'meilisearch', 'meilisearch')
const MOCK = join(HERE, 'mock-llm.js')

const DATA = process.env.ACDE_APP_DATA || join(process.cwd(), '.devdata')
const SOCKETS = process.env.ACDE_APP_SOCKETS || join(tmpdir(), `librechat-acde-${process.pid}`)
const PORT = Number(process.env.PORT || 3000)
const DEBUG = existsSync(join(DATA, 'debug'))

// starting: programs are coming up.  mongo: MongoDB does not answer at the configured address.
// ready: LibreChat answers.  stopped: LibreChat ended and was not started again.
type State = 'starting' | 'mongo' | 'ready' | 'stopped'
let state: State = 'starting'
let lastError = ''
let stopping = false
let settings: Settings = loadSettings(DATA)
const secrets = loadSecrets(DATA)

let lc: ChildProcess | undefined
let lcPort = 0
// the address LibreChat was given (the configured one, or a unix socket that leads to it)
let lcMongoUri = ''
let meili: ChildProcess | undefined
let meiliPort = 0
let mock: ChildProcess | undefined
let mockPort = 0
let restarts = 0
// counts the starts: a new one makes the loops of the one before stop
let generation = 0
const recent: string[] = []

function log(...a: unknown[]) {
  console.log('[librechat-app]', ...a)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The runtime's preload turns every listen() of this process into a unix socket (port 0 too), so "listen
// on 0 and read the port" does not work here: pick a random high port and check that nothing answers.
function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect({ host: '127.0.0.1', port })
    const done = (free: boolean) => {
      c.destroy()
      resolve(free)
    }
    c.setTimeout(500, () => done(false))
    c.once('connect', () => done(false))
    c.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED'))
  })
}

async function freePort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000)
    if (port !== lcPort && port !== meiliPort && port !== mockPort && (await portIsFree(port))) return port
  }
  throw new Error('no free loopback port found')
}

// ---------------------------------------------------------------------------------------------------
// MongoDB: installed on the machine, not part of the app. This part only finds a way to it.
//
// Where the backend shares the machine's network, the configured address is simply connected to. On
// Dopame OS an app's backend runs in a network of its own: its 127.0.0.1 is not the machine's, and
// connections to anywhere else leave through the system proxy, which refuses loopback addresses. A
// MongoDB that listens only on the machine's 127.0.0.1 cannot be reached from there at all; one that also
// listens on an address of the machine (bindIp) can, through the proxy. So, in this order:
//
//   1. the configured address, directly
//   2. for a local address: a socket file in the app's data directory (MongoDB's own, put there with
//      --unixSocketPrefix, or the one of the bridge that `bun install` sets up: scripts/bridge.ts), or
//      MongoDB's socket in /tmp
//   3. the configured host through the system proxy
//   4. for a local address: each of this machine's own addresses through the system proxy (the page
//      reads them with acde:network and hands them over; see public/acde-page/notice.js)
//
// For 3 and 4 LibreChat's driver connects to a unix socket of this backend, which relays each connection
// through the proxy (the driver itself knows no proxies).

type Target = { host: string; port: number } | { path: string }

function tcpOk(target: Target, ms = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const c = 'path' in target ? connect(target.path) : connect({ host: target.host, port: target.port })
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      c.destroy()
      resolve(ok)
    }
    c.setTimeout(ms, () => done(false))
    // A socket file may be the bridge's (scripts/mongo-bridge.js): it accepts, and closes at once when
    // MongoDB itself does not answer. MongoDB never speaks or closes first: open for a moment means there.
    c.once('connect', () => ('path' in target ? setTimeout(() => done(true), 400) : done(true)))
    c.once('close', () => done(false))
    c.once('error', () => done(false))
  })
}

function systemProxy(): { host: string; port: number } | undefined {
  const v = process.env.http_proxy || process.env.HTTP_PROXY || process.env.https_proxy || process.env.HTTPS_PROXY
  if (!v) return undefined
  try {
    const u = new URL(v)
    if (u.protocol !== 'http:') return undefined
    return { host: u.hostname, port: Number(u.port || 80) }
  } catch {
    return undefined
  }
}

/** A connection to host:port made by the system proxy (HTTP CONNECT). */
function viaProxy(host: string, port: number, ms = 5000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const proxy = systemProxy()
    if (!proxy) return reject(new Error('no system proxy'))
    const c = connect(proxy)
    let head = Buffer.alloc(0)
    const fail = (e: Error) => {
      c.destroy()
      reject(e)
    }
    c.setTimeout(ms, () => fail(new Error('timeout')))
    c.once('error', fail)
    c.once('connect', () => {
      const name = host.includes(':') ? `[${host}]` : host
      c.write(`CONNECT ${name}:${port} HTTP/1.1\r\nHost: ${name}:${port}\r\n\r\n`)
    })
    const onData = (d: Buffer) => {
      head = Buffer.concat([head, d])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return head.length > 16384 ? fail(new Error('bad proxy answer')) : undefined
      c.off('data', onData)
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(head.toString('latin1'))
      if (!status || status[1] !== '200') return fail(new Error(`the proxy answered ${status ? status[1] : 'nonsense'}`))
      c.setTimeout(0)
      c.off('error', fail)
      const rest = head.subarray(end + 4)
      if (rest.length) c.unshift(rest)
      resolve(c)
    }
    c.on('data', onData)
  })
}

const isLocalHost = (h: string) => h === 'localhost' || h === '::1' || /^127\./.test(h)

// this machine's addresses as the page reported them (acde:network), newest report wins; kept in the
// data directory, so that the next start does not have to wait for the page to report them again
const ADDRESSES_FILE = join(DATA, 'addresses.json')
let machineAddresses: string[] = (() => {
  try {
    const list = JSON.parse(readFileSync(ADDRESSES_FILE, 'utf8'))
    return Array.isArray(list) ? list.filter((a) => typeof a === 'string').slice(0, 8) : []
  } catch {
    return []
  }
})()
// where the relay sends connections; set by findMongo
let relayTo: { host: string; port: number } | undefined
let relay: ReturnType<typeof createNetServer> | undefined
const RELAY_SOCKET = join(SOCKETS, 'mongo.sock')
// what was tried last, for the page
let mongoTried: string[] = []
let mongoVia = ''

function startRelay() {
  if (relay) return
  mkdirSync(SOCKETS, { recursive: true })
  rmSync(RELAY_SOCKET, { force: true })
  relay = createNetServer((client) => {
    const to = relayTo
    if (!to) return client.destroy()
    client.on('error', () => {})
    client.pause()
    viaProxy(to.host, to.port).then(
      (up) => {
        up.on('error', () => client.destroy())
        client.on('close', () => up.destroy())
        up.on('close', () => client.destroy())
        up.pipe(client)
        client.pipe(up)
        client.resume()
      },
      () => client.destroy(),
    )
  })
  relay.listen(RELAY_SOCKET)
}

/** the address with its host part replaced by a unix socket path */
function withSocket(uri: string, path: string): string {
  const m = /^(mongodb:\/\/(?:[^@/]*@)?)([^/?]+)(.*)$/.exec(uri)
  if (!m) return uri
  let rest = m[3] || '/'
  if (!/[?&]directConnection=/.test(rest)) rest += (rest.includes('?') ? '&' : rest.startsWith('/') ? '?' : '/?') + 'directConnection=true'
  return m[1] + encodeURIComponent(path) + rest
}

/** The address LibreChat is to use for the configured one, or undefined when MongoDB cannot be reached. */
async function findMongo(): Promise<string | undefined> {
  const uri = settings.mongoUri
  const target = mongoTarget(uri)
  // an address whose hosts come from DNS (mongodb+srv): let LibreChat's driver try
  if (!target) return (mongoVia = 'direct'), uri
  const tried: string[] = []
  const label = 'path' in target ? target.path : `${target.host}:${target.port}`
  tried.push(label)
  if (await tcpOk(target)) return (mongoVia = 'direct'), (mongoTried = tried), uri
  if ('path' in target) return (mongoTried = tried), undefined
  const local = isLocalHost(target.host)
  if (local) {
    // MongoDB's socket file: in the app's data directory (the one folder the app and the machine both
    // see on Dopame OS; mongod puts its socket there with --unixSocketPrefix), then in /tmp
    // also the bridge's socket file there, when the configured address is MongoDB's default one
    const bridge = target.port === 27017 ? [join(DATA, 'mongodb-bridge.sock')] : []
    for (const sock of [join(DATA, `mongodb-${target.port}.sock`), ...bridge, `/tmp/mongodb-${target.port}.sock`]) {
      tried.push(sock)
      if (existsSync(sock) && (await tcpOk({ path: sock }))) return (mongoVia = `unix socket ${sock}`), (mongoTried = tried), withSocket(uri, sock)
    }
  }
  if (systemProxy()) {
    const hosts = local ? machineAddresses : [target.host]
    for (const host of hosts) {
      tried.push(`${host}:${target.port} (system proxy)`)
      try {
        ;(await viaProxy(host, target.port)).destroy()
      } catch {
        continue
      }
      relayTo = { host, port: target.port }
      startRelay()
      mongoVia = `system proxy to ${host}:${target.port}`
      mongoTried = tried
      return withSocket(uri, RELAY_SOCKET)
    }
  }
  mongoTried = tried
  return undefined
}

// ---------------------------------------------------------------------------------------------------
// Bundled programs

// Dopame OS runs a backend in a sandbox without /lib64/ld-linux-x86-64.so.2, the loader ordinary Linux
// programs name. scripts/unpack.ts rewrites that name inside the bundled Meilisearch to LOADER_LINK; here
// the link is pointed at the loader this system has. On Dopame OS (NixOS based) the loader and the usual
// libraries are in the nix-ld directory, which programs do not search by themselves.
const LOADER_LINK = '/tmp/librechat-acde/ld.so'
const NIX_LD_DIR = '/run/current-system/sw/share/nix-ld/lib'
const LOADERS = [join(NIX_LD_DIR, 'ld.so'), '/lib64/ld-linux-x86-64.so.2', '/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2', '/usr/lib64/ld-linux-x86-64.so.2', '/usr/lib/ld-linux-x86-64.so.2']

function prepareLoader(): string[] | undefined {
  const loader = LOADERS.find((p) => existsSync(p))
  if (!loader) return undefined
  mkdirSync(join(LOADER_LINK, '..'), { recursive: true })
  let current = ''
  try {
    current = readlinkSync(LOADER_LINK)
  } catch {}
  if (current !== loader) {
    rmSync(LOADER_LINK, { force: true })
    symlinkSync(loader, LOADER_LINK)
  }
  return loader.startsWith(NIX_LD_DIR) ? [NIX_LD_DIR] : []
}

// Dopame OS gives an app (its page, this backend and everything the backend starts) a memory limit that
// follows heapMb in acde.config.jsonc (2 GiB with the 512 set there; 1 GiB by default, which this app
// passed) and 256 threads in all. Programs size their thread pools, and with them part of their memory,
// by the number of processors they may use; on a machine with many processors that alone would pass the
// limits. So each child is started through taskset (util-linux) when it is there, limited to a few
// processors, and the settings below keep each program's memory down.
const TASKSET = (process.env.PATH || '').split(':').concat(['/run/current-system/sw/bin', '/usr/bin', '/bin']).map((d) => join(d, 'taskset')).find((f) => d_ok(f))
function d_ok(f: string) {
  try {
    return statSync(f).isFile()
  } catch {
    return false
  }
}
function limited(cpus: number, program: string, args: string[]): [string, string[]] {
  if (!TASKSET || availableParallelism() <= cpus) return [program, args]
  return [TASKSET, ['-c', `0-${cpus - 1}`, program, ...args]]
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
  // the children talk to each other on 127.0.0.1: never through a proxy
  const local = 'localhost,127.0.0.1,::1'
  env.no_proxy = [env.no_proxy, local].filter(Boolean).join(',')
  env.NO_PROXY = [env.NO_PROXY, local].filter(Boolean).join(',')
  return { ...env, ...extra }
}

/** The demo model service; resolves to its port (0 when it could not be started). */
function startMock(): Promise<number> {
  return new Promise((resolve) => {
    if (!existsSync(MOCK)) {
      log(`demo model service: ${MOCK} is missing`)
      return resolve(0)
    }
    // run without the runtime's preload, so that it listens on a real loopback port LibreChat can call
    const env = childEnv({})
    for (const k of ['BUN_OPTIONS', 'NODE_OPTIONS', 'ACDE_APP_SOCKETS', 'PORT']) delete env[k]
    // a few requests a minute: no need for the JIT compiler's memory
    env.BUN_JSC_useJIT = 'false'
    const [program, args] = limited(1, process.execPath, [MOCK])
    const child = spawn(program, args, { cwd: DATA, env, stdio: ['ignore', 'pipe', 'pipe'] })
    mock = child
    let first = true
    const timer = setTimeout(() => first && ((first = false), resolve(0)), 15_000)
    child.stdout?.on('data', (b: Buffer) => {
      if (!first) return
      first = false
      clearTimeout(timer)
      const port = Number(b.toString().trim().split('\n')[0])
      resolve(Number.isInteger(port) && port > 0 ? port : 0)
    })
    child.stderr?.on('data', (b: Buffer) => log('demo model service:', b.toString().trim().slice(0, 500)))
    child.on('error', (e) => {
      log(`demo model service could not be started: ${e.message}`)
      if (first) {
        first = false
        clearTimeout(timer)
        resolve(0)
      }
    })
    child.on('exit', (code) => {
      if (mock === child) mock = undefined
      if (!stopping) log(`demo model service exited (code ${code})`)
    })
  })
}

/** Meilisearch, for LibreChat's conversation search; resolves to its port (0: search stays off). */
async function startMeili(): Promise<number> {
  // After a page reload the runtime starts a new backend while the Meilisearch of the one before may
  // still be closing its database: the new one then exits at once ("database is locked"). Try again.
  for (let attempt = 1; attempt <= 4; attempt++) {
    const port = await startMeiliOnce()
    if (port < 0) return 0
    if (port || stopping) return port
    if (attempt < 4) {
      log(`search: starting Meilisearch again (attempt ${attempt + 1})`)
      await sleep(1500)
    }
  }
  log('search: Meilisearch did not start; conversation search is off')
  return 0
}

async function startMeiliOnce(): Promise<number> {
  if (!existsSync(MEILI_BIN)) {
    log(`search: ${MEILI_BIN} is missing; conversation search is off`)
    return -1 // not worth another try
  }
  try {
    // a package that travelled as a zip has lost the executable bit
    if (!(statSync(MEILI_BIN).mode & 0o100)) chmodSync(MEILI_BIN, 0o755)
  } catch (e) {
    log(`search: ${MEILI_BIN} is not executable (${(e as Error).message}); conversation search is off`)
    return -1 // not worth another try
  }
  const libs = prepareLoader()
  if (!libs) {
    log('search: no dynamic loader found on this system; conversation search is off')
    return -1 // not worth another try
  }
  const dir = join(DATA, 'meili')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = childEnv({
    MEILI_NO_ANALYTICS: 'true',
    // Meilisearch's allocator (mimalloc) keeps freed memory for a while by default; with this it goes
    // back to the system at once. After indexing Chinese text (its word dictionary stays loaded) that
    // was about 165 MB against about 105 MB in our measurements (see the note at limited())
    MIMALLOC_PURGE_DELAY: '0',
    LD_LIBRARY_PATH: [...libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
  })
  const args = [
    '--http-addr', `127.0.0.1:${port}`, '--master-key', secrets.meiliKey,
    '--db-path', join(dir, 'data.ms'), '--dump-dir', join(dir, 'dumps'), '--snapshot-dir', join(dir, 'snapshots'),
    '--no-analytics', '--env', 'production', '--log-level', 'WARN',
    // by default Meilisearch indexes with two thirds of the machine's memory; one person's conversations
    // need little (see the note at limited())
    '--max-indexing-memory', '64Mb', '--max-indexing-threads', '1',
  ]
  const [program, programArgs] = limited(2, MEILI_BIN, args)
  const child = spawn(program, programArgs, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  meili = child
  let failed = false
  const out = (b: Buffer) => {
    const s = b.toString().trim()
    if (s) log('meilisearch:', s.slice(0, 600))
  }
  child.stdout?.on('data', out)
  child.stderr?.on('data', out)
  child.on('error', (e) => {
    failed = true
    log(`search: Meilisearch could not be started: ${e.message}`)
  })
  child.on('exit', (code, signal) => {
    failed = true
    if (meili === child) meili = undefined
    if (!stopping) log(`search: Meilisearch exited (code ${code}, signal ${signal})`)
  })
  for (let i = 0; i < 150 && !failed; i++) {
    if (await httpOk(port, '/health')) return port
    await sleep(200)
  }
  if (!failed) {
    // running but silent: do not leave it behind
    try {
      child.kill('SIGKILL')
    } catch {}
  }
  return 0
}

function httpOk(port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', timeout: 2000, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.end()
  })
}

// ---------------------------------------------------------------------------------------------------
// LibreChat

const dirs = {
  files: join(DATA, 'librechat'),
  logs: join(DATA, 'logs'),
  config: join(DATA, 'librechat.yaml'),
}

function librechatEnv(): Record<string, string> {
  const env = childEnv({
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(lcPort),
    MONGO_URI: lcMongoUri,
    // the page's origin in Dopame
    DOMAIN_CLIENT: 'http://acde.local',
    DOMAIN_SERVER: 'http://acde.local',
    // http://acde.local is not https: a Secure cookie would never come back, and the sign-in would be lost
    SESSION_COOKIE_SECURE: 'false',
    TRUST_PROXY: '1',
    CONFIG_PATH: dirs.config,
    // patches/0001: uploads, generated images and avatars go here instead of next to the code
    LIBRECHAT_DATA_DIR: dirs.files,
    LIBRECHAT_LOG_DIR: dirs.logs,
    JWT_SECRET: secrets.jwtSecret,
    JWT_REFRESH_SECRET: secrets.jwtRefreshSecret,
    CREDS_KEY: secrets.credsKey,
    CREDS_IV: secrets.credsIv,
    ALLOW_EMAIL_LOGIN: 'true',
    ALLOW_REGISTRATION: 'true',
    ALLOW_SOCIAL_LOGIN: 'false',
    ALLOW_UNVERIFIED_EMAIL_LOGIN: 'true',
    // one person's own machine: nobody to ban, and a ban would lock the only user out
    BAN_VIOLATIONS: 'false',
    // LibreChat limits sign-ins, registrations and messages per client address (7 sign-ins in 5 minutes,
    // 5 registrations an hour by default). Here every request comes from the one person at this machine
    // and reaches LibreChat from the same address: the limits would only get in that person's way
    LOGIN_MAX: '1000',
    REGISTER_MAX: '1000',
    LIMIT_MESSAGE_IP: 'false',
    LIMIT_MESSAGE_USER: 'false',
    LIMIT_CONCURRENT_MESSAGES: 'false',
    // exactly one LibreChat process runs here: its scheduler may start without a shared store
    SCHEDULES_SINGLE_PROCESS: 'true',
    // everything is on this machine; compressing would only delay the pieces of a streamed reply
    DISABLE_COMPRESSION: 'true',
    NO_INDEX: 'true',
    DEBUG_LOGGING: 'true',
    DEBUG_CONSOLE: 'false',
    CONSOLE_JSON: 'false',
    APP_TITLE: 'LibreChat',
    // the model list starts with the services of this app (the demo model first); the big providers
    // follow and ask each user for their own key, as upstream does with "user_provided"
    ENDPOINTS: 'custom,agents,openAI,google',
    OPENAI_API_KEY: 'user_provided',
    GOOGLE_KEY: 'user_provided',
    SEARCH: meiliPort ? 'true' : 'false',
    MEILI_NO_ANALYTICS: 'true',
  })
  if (meiliPort) {
    env.MEILI_HOST = `http://127.0.0.1:${meiliPort}`
    env.MEILI_MASTER_KEY = secrets.meiliKey
  }
  // LibreChat's server holds about 390 MB with Bun's JIT compiler and about 330 MB without it (see
  // limited()), and it mostly waits for the database and the model
  env.BUN_JSC_useJIT = 'false'
  // Bun's native allocations use the same allocator as Meilisearch (see startMeili): about 10 MB less
  env.MIMALLOC_PURGE_DELAY = '0'
  // native modules of LibreChat's dependencies (sharp, canvas) need libstdc++, which on Dopame OS is in
  // the nix-ld directory that programs do not search by themselves
  const libs = existsSync(NIX_LD_DIR) ? [NIX_LD_DIR] : []
  const libPath = [...libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':')
  if (libPath) env.LD_LIBRARY_PATH = libPath
  delete env.ACDE_APP_SOCKETS
  delete env.BUN_OPTIONS
  delete env.NODE_OPTIONS
  return env
}

function keep(line: string) {
  recent.push(line)
  if (recent.length > 40) recent.shift()
}

const clean = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

async function start() {
  if (stopping) return
  const mine = ++generation
  state = 'starting'
  lastError = ''
  for (const d of [DATA, dirs.files, dirs.logs, SOCKETS]) mkdirSync(d, { recursive: true })
  const entry = join(LC, 'api', 'server', 'index.js')
  if (!existsSync(entry)) {
    state = 'stopped'
    lastError = `LibreChat is missing from the package (${entry}); run "bun install" in the project before building`
    return log(lastError)
  }

  // MongoDB first: without it LibreChat exits at once. Wait for it; the page says what is missing.
  let mongoUri: string | undefined
  for (let i = 0; !(mongoUri = await findMongo()); i++) {
    if (stopping || mine !== generation) return
    // the first tries may only fail because the page has not reported this machine's addresses yet
    if (i >= 2) {
      if (state !== 'mongo') log(`MongoDB does not answer at ${redactMongoUri(settings.mongoUri)} (tried ${mongoTried.join(', ')}); waiting for it`)
      state = 'mongo'
    }
    await sleep(i < 2 ? 500 : i < 30 ? 1000 : 2000)
  }
  if (stopping || mine !== generation) return
  state = 'starting'
  lcMongoUri = mongoUri

  if (!mock) mockPort = await startMock()
  if (!meili) meiliPort = await startMeili()
  if (stopping || mine !== generation) return
  lcPort = await freePort()
  writeFileSync(dirs.config, librechatConfig(settings, mockPort), { mode: 0o600 })

  log(`starting LibreChat on 127.0.0.1:${lcPort} (MongoDB ${redactMongoUri(settings.mongoUri)} by ${mongoVia}, search ${meiliPort ? 'on port ' + meiliPort : 'off'}, demo model ${mockPort ? 'on port ' + mockPort : 'off'})`)
  // the working directory is in the data directory: LibreChat keeps a few cache files under ./data
  const [program, programArgs] = limited(4, process.execPath, [entry])
  const child = spawn(program, programArgs, { cwd: dirs.files, env: librechatEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  lc = child
  const out = (b: Buffer) => {
    for (const raw of b.toString().split('\n')) {
      const line = clean(raw).trim()
      if (!line) continue
      keep(line)
      if (DEBUG || /\berror\b|Server listening|Connected to MongoDB/i.test(line)) log('librechat:', line.slice(0, 800))
    }
  }
  child.stdout?.on('data', out)
  child.stderr?.on('data', out)
  child.on('error', (e) => {
    if (lc === child) lc = undefined
    state = 'stopped'
    lastError = `LibreChat could not be started: ${e.message}`
    log(lastError)
  })
  child.on('exit', (code, signal) => {
    if (lc !== child) return
    lc = undefined
    if (stopping || mine !== generation) return
    log(`LibreChat exited (code ${code}, signal ${signal})`)
    const wasReady = state === 'ready'
    if (wasReady) restarts = 0
    if (restarts < 3) {
      restarts++
      state = 'starting'
      setTimeout(() => void start(), 800)
    } else {
      state = 'stopped'
      const errors = recent.filter((l) => /error|ECONN|Mongo|fail/i.test(l)).slice(-4)
      lastError = `LibreChat stopped (code ${code}).\n${(errors.length ? errors : recent.slice(-4)).join('\n')}`.slice(0, 1500)
    }
  })
  // /readyz turns OK when LibreChat has finished its start-up work (before that it answers 503 to a
  // message being sent); /health is enough if that takes very long
  for (let i = 0; i < 1200 && lc === child && mine === generation; i++) {
    if (await httpOk(lcPort, i < 240 ? '/readyz' : '/health')) {
      if (lc !== child || mine !== generation) return
      state = 'ready'
      log('LibreChat is ready')
      return
    }
    await sleep(250)
  }
}

/** Ends LibreChat and starts it again with the current settings (the other programs stay). */
async function restartLibreChat() {
  generation++
  const child = lc
  lc = undefined
  state = 'starting'
  restarts = 0
  if (child) {
    const gone = new Promise((r) => child.once('exit', r))
    try {
      child.kill('SIGTERM')
    } catch {}
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {}
    }, 5000)
    await gone
    clearTimeout(timer)
  }
  void start()
}

function shutdown() {
  if (stopping) return
  stopping = true
  for (const c of [lc, meili, mock]) {
    try {
      c?.kill('SIGTERM')
    } catch {}
  }
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('exit', () => {
  for (const c of [lc, meili, mock]) {
    try {
      c?.kill('SIGTERM')
    } catch {}
  }
})

// ---------------------------------------------------------------------------------------------------
// HTTP

function json(res: ServerResponse, code: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(text)) })
  res.end(text)
}

function readBody(req: IncomingMessage, limit = 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function statusBody() {
  return {
    state,
    message: lastError,
    mongoUri: redactMongoUri(settings.mongoUri),
    dataDir: DATA,
    mongoTried,
    mongoVia: state === 'mongo' ? '' : mongoVia,
    sandboxed: !!systemProxy(),
    search: meiliPort > 0,
    demoModel: mockPort > 0,
    demoEndpoint: DEMO_ENDPOINT,
    demoModels: DEMO_MODELS,
  }
}

const publicService = (s: ModelService) => ({ name: s.name, baseURL: s.baseURL, models: s.models, hasKey: !!s.apiKey })

/** Asks an OpenAI-compatible service for its models: tells whether the address and key work. */
async function probeService(s: ModelService): Promise<{ ok: true; models: string[] } | { ok: false; message: string }> {
  try {
    const r = await fetch(s.baseURL + '/models', { headers: s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}, signal: AbortSignal.timeout(15_000) })
    const text = await r.text()
    if (!r.ok) return { ok: false, message: `the service answered ${r.status}: ${text.slice(0, 200)}` }
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      return { ok: false, message: 'the service did not answer with JSON at /models; check that the address ends where the API starts (often /v1)' }
    }
    const list = Array.isArray((data as { data?: unknown }).data) ? (data as { data: { id?: unknown }[] }).data : Array.isArray(data) ? (data as { id?: unknown }[]) : []
    return { ok: true, models: list.map((m) => String(m?.id ?? '')).filter(Boolean).slice(0, 500) }
  } catch (e) {
    return { ok: false, message: `the service could not be reached: ${(e as Error).message}` }
  }
}

// Routes of the adapter itself, under /acde/ (LibreChat has nothing there). Only this app's own pages can
// reach the backend at all.
async function handleOwn(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', 'http://acde.local')
  const path = url.pathname
  if (path === '/acde/status') return json(res, 200, statusBody())
  if (path === '/acde/mongo' && req.method === 'POST') {
    let body: { mongoUri?: unknown }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return json(res, 400, { error: 'the request is not JSON' })
    }
    const checked = checkMongoUri(body.mongoUri)
    if ('error' in checked) return json(res, 400, { error: checked.error })
    settings = { ...settings, mongoUri: checked.uri }
    saveSettings(DATA, settings)
    log(`MongoDB address set to ${redactMongoUri(checked.uri)}`)
    void restartLibreChat()
    return json(res, 200, { ok: true, mongoUri: redactMongoUri(checked.uri) })
  }
  if (path === '/acde/addresses' && req.method === 'POST') {
    // the page tells which addresses this machine has (the backend cannot see them from its own network)
    let body: { addresses?: unknown }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return json(res, 400, { error: 'the request is not JSON' })
    }
    const list = Array.isArray(body.addresses) ? body.addresses : []
    machineAddresses = [...new Set(list.map((a) => String(a).split('/')[0].trim()).filter((a) => /^[0-9a-fA-F.:]{3,45}$/.test(a) && !isLocalHost(a)))].slice(0, 8)
    try {
      mkdirSync(DATA, { recursive: true })
      writeFileSync(ADDRESSES_FILE, JSON.stringify(machineAddresses))
    } catch {}
    return json(res, 200, { ok: true, addresses: machineAddresses })
  }
  if (path === '/acde/retry' && req.method === 'POST') {
    void restartLibreChat()
    return json(res, 200, { ok: true })
  }
  if (path === '/acde/services' && req.method === 'GET') {
    return json(res, 200, { services: settings.services.map(publicService), demoEndpoint: mockPort ? DEMO_ENDPOINT : null })
  }
  if (path === '/acde/services/test' && req.method === 'POST') {
    let body: Record<string, unknown>
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return json(res, 400, { error: 'the request is not JSON' })
    }
    // testing a saved service again: its key is not sent back by the page
    const saved = settings.services.find((s) => s.name === body.name)
    const service = cleanService({ ...body, apiKey: body.apiKey || saved?.apiKey || '' })
    if ('error' in service) return json(res, 400, { error: service.error })
    return json(res, 200, await probeService(service))
  }
  if (path === '/acde/services' && req.method === 'POST') {
    let body: Record<string, unknown>
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return json(res, 400, { error: 'the request is not JSON' })
    }
    const saved = settings.services.find((s) => s.name === body.name)
    const service = cleanService({ ...body, apiKey: body.apiKey || saved?.apiKey || '' })
    if ('error' in service) return json(res, 400, { error: service.error })
    const others = settings.services.filter((s) => s.name.toLowerCase() !== service.name.toLowerCase())
    if (others.length >= 20) return json(res, 400, { error: 'at most 20 model services can be kept' })
    settings = { ...settings, services: [...others, service] }
    saveSettings(DATA, settings)
    log(`model service "${service.name}" saved (${service.baseURL})`)
    // LibreChat reads its configuration when it starts
    await restartLibreChat()
    return json(res, 200, { ok: true, service: publicService(service) })
  }
  if (path === '/acde/services' && req.method === 'DELETE') {
    const name = url.searchParams.get('name') || ''
    const others = settings.services.filter((s) => s.name !== name)
    if (others.length === settings.services.length) return json(res, 404, { error: `no model service named "${name}"` })
    settings = { ...settings, services: others }
    saveSettings(DATA, settings)
    log(`model service "${name}" removed`)
    await restartLibreChat()
    return json(res, 200, { ok: true })
  }
  if (await handleFeature(req, res, url, { lcPort: () => lcPort, state: () => state })) return
  json(res, 404, { error: 'not_found' })
}

function hopHeaders(h: IncomingMessage['headers']) {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || k === 'connection' || k === 'keep-alive') continue
    // no conditional requests: the runtime's HTTP client takes a 304 for a broken response
    if (k === 'if-none-match' || k === 'if-modified-since') continue
    out[k] = v
  }
  out['x-forwarded-proto'] = 'http'
  out['x-forwarded-for'] = '127.0.0.1'
  // LibreChat refuses API requests whose User-Agent its parser does not know as a browser ("Illegal
  // request"), and Dopame's ("... acde/1.1") is not known to it: say which engine family it is
  const ua = String(h['user-agent'] || '')
  if (!/\b(Chrome|Chromium|Firefox|Safari|Edg)\//.test(ua)) out['user-agent'] = `${ua || 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'} Chrome/130.0.0.0 Safari/537.36`
  return out
}

function forward(req: IncomingMessage, res: ServerResponse) {
  const up = httpRequest({ host: '127.0.0.1', port: lcPort, path: req.url, method: req.method, headers: hopHeaders(req.headers), agent: false }, (ur) => {
    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(ur.headers)) {
      if (v === undefined || k === 'connection' || k === 'keep-alive' || k === 'transfer-encoding') continue
      headers[k] = v
    }
    res.writeHead(ur.statusCode || 502, ur.statusMessage, headers)
    // a streamed reply (text/event-stream) must reach the page piece by piece
    if (String(ur.headers['content-type'] || '').includes('text/event-stream')) res.flushHeaders()
    ur.pipe(res)
    res.on('close', () => ur.destroy())
  })
  up.on('error', (e) => {
    log(`forward ${req.method} ${(req.url || '').slice(0, 120)}: ${e.message}`)
    if (res.headersSent) return res.destroy()
    json(res, 502, { error: 'librechat_unreachable', message: String(e.message || e) })
  })
  req.pipe(up)
  req.on('aborted', () => up.destroy())
}

// API requests that arrive while LibreChat is starting (or starting again after a settings change) wait
// here instead of failing.
function whenReady(req: IncomingMessage, res: ServerResponse) {
  const t0 = Date.now()
  let gone = false
  res.on('close', () => (gone = true))
  const again = () => {
    if (gone || stopping) return
    if (state === 'ready') return forward(req, res)
    if (state === 'stopped' || state === 'mongo' || Date.now() - t0 > 120_000) {
      return json(res, 503, { error: `librechat_${state}`, message: lastError || 'LibreChat is not running yet' })
    }
    setTimeout(again, 150)
  }
  again()
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
}

function distFile(pathname: string): string | undefined {
  let p: string
  try {
    p = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  const file = normalize(join(DIST, p))
  if (!file.startsWith(DIST + '/')) return undefined
  try {
    return statSync(file).isFile() ? file : undefined
  } catch {
    return undefined
  }
}

// LibreChat's web client is a single-page app: every route of it is the same index.html. It is sent from
// here (not from LibreChat's server) so that the window has a page at once, while LibreChat is still
// starting or MongoDB is missing. Compared with the file LibreChat built:
//   - the tag that starts the web client (its entry module) is taken out and its address kept in a <meta>:
//     public/acde-page/notice.js adds the tag when LibreChat's server answers, so the client never
//     starts against a server that cannot answer yet. (An earlier version held the page's parser back
//     with a script the backend answered late; Dopame delivers no clicks to a page in that state, and
//     the buttons of the "MongoDB cannot be reached" notice did nothing.)
//   - the notice script and the adapter's stylesheet and link guard are added
//   - the service worker registration is left out (Dopame pages have no service worker)
let indexCache: { key: string; html: string } | undefined
function indexHtml(): string | undefined {
  const file = join(DIST, 'index.html')
  let st
  try {
    st = statSync(file)
  } catch {
    return undefined
  }
  const key = `${st.size}-${st.mtimeMs}`
  if (indexCache?.key !== key) {
    let entry = ''
    const html = readFileSync(file, 'utf8')
      .replace(/<script[^>]*id="vite-plugin-pwa:register-sw"[^>]*><\/script>/, '')
      .replace(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"[^>]*><\/script>/, (_tag, src: string) => {
        entry = src
        return ''
      })
      .replace('<head>', () => `<head><meta name="acde-entry" content="${entry}"><script src="/acde-page/guard.js"></script>`)
      .replace('</head>', '<link rel="stylesheet" href="/acde-page/page.css"></head>')
      .replace(/(<body[^>]*>)/, '$1<script src="/acde-page/notice.js"></script>')
    if (!entry) log('index.html has no entry module tag: the web client will not start')
    indexCache = { key, html }
  }
  return indexCache.html
}

function sendStatic(req: IncomingMessage, res: ServerResponse, file: string) {
  // always a full 200 without validators (see hopHeaders)
  const head: Record<string, string> = {
    'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-store',
    'content-length': String(statSync(file).size),
  }
  res.writeHead(200, head)
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// paths LibreChat's server answers itself; everything else that is not a file of the web client is a
// route of the single-page app
const SERVER_PATHS = /^\/(api|oauth|images|avatars|health|livez|readyz|metrics|\.well-known)(\/|$)/

const server = createServer((req, res) => {
  const url = req.url || '/'
  const pathname = url.split('?')[0]
  if (pathname.startsWith('/acde/')) {
    void handleOwn(req, res).catch((e) => {
      log(`${req.method} ${pathname}: ${(e as Error).message}`)
      if (!res.headersSent) json(res, 500, { error: 'internal', message: String((e as Error).message || e) })
      else res.destroy()
    })
    return
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && !SERVER_PATHS.test(pathname)) {
    const file = pathname === '/' || pathname === '/index.html' ? undefined : distFile(pathname)
    if (file) return sendStatic(req, res, file)
    if (!extname(pathname) || pathname === '/index.html') {
      const html = indexHtml()
      if (html !== undefined) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(html)) })
        return res.end(req.method === 'HEAD' ? undefined : html)
      }
    }
  }
  if (state !== 'ready') return whenReady(req, res)
  forward(req, res)
})

// The runtime's HTTP client keeps connections and reuses them; never close an idle one under it.
server.keepAliveTimeout = 0
server.headersTimeout = 0
server.requestTimeout = 0
server.timeout = 0
// The HTTP server does not listen on PORT itself. The runtime's client sends one request per connection
// and often reads slowly, because the page is busy; when Bun's HTTP server closes such a connection the
// client now and then sees it end before the whole body arrived, and a stylesheet, a script or an API
// answer is lost. So the HTTP server listens on a socket of its own, and what listens on PORT is a plain
// byte relay to it, which hands every byte to the client and only then closes its side.
const INNER = join(SOCKETS, 'http.sock')
mkdirSync(SOCKETS, { recursive: true })
rmSync(INNER, { force: true })
server.listen(INNER)
createNetServer({ allowHalfOpen: true }, (client) => {
  const up = connect(INNER)
  const pump = (from: Socket, to: Socket) => {
    from.on('data', (d: Buffer) => {
      if (!to.write(d)) {
        from.pause()
        to.once('drain', () => from.resume())
      }
    })
    from.on('end', () => to.end())
    from.on('error', () => to.destroy())
    from.on('close', () => !to.writableEnded && to.destroy())
  }
  pump(client, up)
  pump(up, client)
}).listen(PORT, () => log(`backend listening (PORT ${PORT})`))

void start()
