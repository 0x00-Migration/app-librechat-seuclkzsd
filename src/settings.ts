// What the app keeps for itself in its data directory, next to LibreChat's own data:
//
//   settings.json   the MongoDB address and the model services the user added in the app
//   secrets.json    keys generated on the first start (token signing, credential encryption, Meilisearch)
//   librechat.yaml  LibreChat's configuration file, written from the two above each time LibreChat starts
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_MONGO_URI = 'mongodb://127.0.0.1:27017/LibreChat'
export const DEMO_ENDPOINT = 'Demo'
export const DEMO_MODELS = ['demo-echo', 'demo-fast']

export interface ModelService {
  /** the name shown in LibreChat's model list */
  name: string
  /** the service's OpenAI-compatible address, for example https://api.example.com/v1 */
  baseURL: string
  apiKey: string
  /** model names offered in the list; when empty they are asked from the service (GET /models) */
  models: string[]
}

export interface Settings {
  mongoUri: string
  services: ModelService[]
}

export interface Secrets {
  jwtSecret: string
  jwtRefreshSecret: string
  credsKey: string
  credsIv: string
  meiliKey: string
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

// written whole or not at all: a half-written settings file would lose the user's model services
function writeJson(file: string, value: unknown) {
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
  try {
    chmodSync(file, 0o600)
  } catch {}
}

export function loadSettings(dir: string): Settings {
  const s = readJson<Partial<Settings>>(join(dir, 'settings.json')) || {}
  const services = Array.isArray(s.services) ? s.services.map(cleanService).filter((x): x is ModelService => !!x && !('error' in x)) : []
  return {
    mongoUri: typeof s.mongoUri === 'string' && s.mongoUri.trim() ? s.mongoUri.trim() : process.env.LIBRECHAT_MONGO_URI || DEFAULT_MONGO_URI,
    services,
  }
}

export function saveSettings(dir: string, s: Settings) {
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, 'settings.json'), s)
}

export function loadSecrets(dir: string): Secrets {
  const file = join(dir, 'secrets.json')
  const have = readJson<Partial<Secrets>>(file) || {}
  const hex = (v: unknown, bytes: number) => (typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v) ? v : randomBytes(bytes).toString('hex'))
  const s: Secrets = {
    jwtSecret: hex(have.jwtSecret, 32),
    jwtRefreshSecret: hex(have.jwtRefreshSecret, 32),
    credsKey: hex(have.credsKey, 32),
    credsIv: hex(have.credsIv, 16),
    meiliKey: hex(have.meiliKey, 24),
  }
  if (!existsSync(file) || JSON.stringify(have) !== JSON.stringify(s)) {
    mkdirSync(dir, { recursive: true })
    writeJson(file, s)
  }
  return s
}

/** A MongoDB address the driver can take, or the reason it cannot. */
export function checkMongoUri(value: unknown): { uri: string } | { error: string } {
  if (typeof value !== 'string' || !value.trim()) return { error: 'the address is empty' }
  const uri = value.trim()
  if (uri.length > 2000) return { error: 'the address is too long' }
  if (!/^mongodb(\+srv)?:\/\/[^\s]+$/.test(uri)) return { error: 'the address must start with mongodb:// or mongodb+srv:// and contain no spaces' }
  return { uri }
}

/** host and port (or socket path) to try a connection to; undefined when it cannot be told from the address (mongodb+srv) */
export function mongoTarget(uri: string): { host: string; port: number } | { path: string } | undefined {
  const m = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri)
  if (!m) return undefined
  const first = m[1].split(',')[0]
  if (first.includes('%2F') || first.includes('%2f')) {
    try {
      return { path: decodeURIComponent(first) }
    } catch {
      return undefined
    }
  }
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(first)
  if (v6) return { host: v6[1], port: Number(v6[2] || 27017) }
  const [host, port] = first.split(':')
  return { host, port: Number(port || 27017) }
}

/** the address without the password, for showing in the page and in logs */
export function redactMongoUri(uri: string): string {
  return uri.replace(/^(mongodb(?:\+srv)?:\/\/[^:@/]*):[^@/]*@/, '$1:***@')
}

const RESERVED = new Set(['demo', 'openai', 'azureopenai', 'google', 'anthropic', 'agents', 'assistants', 'azureassistants', 'bedrock', 'custom', 'gptplugins', 'bingai', 'chatgptbrowser'])

export function cleanService(value: unknown): ModelService | { error: string } {
  const v = (value || {}) as Record<string, unknown>
  const name = typeof v.name === 'string' ? v.name.trim() : ''
  if (!name) return { error: 'a name is needed' }
  if (name.length > 40 || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name)) return { error: 'the name may hold letters, digits, spaces, dots, dashes and underscores (at most 40 characters)' }
  if (RESERVED.has(name.toLowerCase())) return { error: `the name "${name}" is taken by LibreChat itself; choose another` }
  const baseURL = typeof v.baseURL === 'string' ? v.baseURL.trim().replace(/\/+$/, '') : ''
  let url: URL
  try {
    url = new URL(baseURL)
  } catch {
    return { error: 'the address must be a full URL such as https://api.example.com/v1' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'the address must start with http:// or https://' }
  const apiKey = typeof v.apiKey === 'string' ? v.apiKey.trim() : ''
  if (apiKey.length > 4000 || /[\r\n]/.test(apiKey)) return { error: 'the key is not valid' }
  const raw = Array.isArray(v.models) ? v.models : typeof v.models === 'string' ? v.models.split(/[,\n]/) : []
  const models = [...new Set(raw.map((m) => String(m).trim()).filter((m) => m && m.length <= 200))].slice(0, 200)
  return { name, baseURL, apiKey, models }
}

/** LibreChat's configuration (JSON is YAML). */
export function librechatConfig(settings: Settings, mockPort: number): string {
  const custom: Record<string, unknown>[] = []
  if (mockPort) {
    custom.push({
      name: DEMO_ENDPOINT,
      apiKey: 'demo',
      baseURL: `http://127.0.0.1:${mockPort}/v1`,
      models: { default: DEMO_MODELS, fetch: false },
      titleConvo: true,
      titleModel: 'demo-fast',
      modelDisplayLabel: 'Demo',
    })
  }
  for (const s of settings.services) {
    custom.push({
      name: s.name,
      // LibreChat refuses an empty key; services without one (a local Ollama, say) ignore what is sent
      apiKey: s.apiKey || 'none',
      baseURL: s.baseURL,
      models: { default: s.models.length ? s.models : ['default'], fetch: s.models.length === 0 },
      titleConvo: true,
      modelDisplayLabel: s.name,
    })
  }
  const config = {
    version: '1.3.19',
    cache: true,
    interface: { presets: true },
    endpoints: { custom },
  }
  return JSON.stringify(config, null, 2) + '\n'
}
