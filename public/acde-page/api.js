// Shared helpers of the adapter's page scripts: talking to LibreChat's API with the web client's own
// session, and nudging the web client (a route change, a refetch) so that the window shows what was done.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** True when the page is shown in Chinese. */
export function isZh() {
  // LibreChat keeps the language the user chose in the page's storage; before any choice it follows
  // the system language, as this does. (<html lang> is not used: it says en-US until the client starts.)
  let lang = ''
  try {
    lang = String(localStorage.getItem('lang') || '').replace(/"/g, '')
  } catch {}
  return (lang || navigator.language || 'en').toLowerCase().startsWith('zh')
}
/** Picks the text for the display language. */
export const L = (en, zh) => (isZh() ? zh : en)

export class AppError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export async function status() {
  try {
    return await (await fetch('/acde/status', { cache: 'no-store' })).json()
  } catch {
    return { state: 'starting' }
  }
}

/** Resolves when LibreChat's server answers; rejects when it cannot start. */
export async function serverReady(timeoutMs = 180000) {
  const t0 = Date.now()
  for (;;) {
    const s = await status()
    if (s.state === 'ready') return s
    if (s.state === 'mongo') throw new AppError('mongodb_unreachable', `MongoDB does not answer at ${s.mongoUri}; LibreChat needs it. Tried: ${(s.mongoTried || []).join(', ')}. The app window says what to do.`)
    if (s.state === 'stopped') throw new AppError('server_stopped', s.message || 'LibreChat did not start')
    if (Date.now() - t0 > timeoutMs) throw new AppError('server_starting', 'LibreChat is still starting; try again in a moment')
    await sleep(500)
  }
}

// LibreChat's access token lives in the web client's memory; its refresh cookie belongs to this page. So
// the adapter asks for an access token of its own with the same cookie, exactly as the web client does
// when the page loads. '' when nobody is signed in.
let cached = { token: '', at: 0, user: null }

export async function token(force = false) {
  if (!force && cached.token && Date.now() - cached.at < 5 * 60 * 1000) return cached.token
  await serverReady()
  try {
    const r = await fetch('/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const j = r.ok ? await r.json().catch(() => null) : null
    cached = j && typeof j.token === 'string' && j.token ? { token: j.token, at: Date.now(), user: j.user || null } : { token: '', at: 0, user: null }
  } catch {
    cached = { token: '', at: 0, user: null }
  }
  return cached.token
}

export function forgetToken() {
  cached = { token: '', at: 0, user: null }
}

export async function signedIn() {
  return !!(await token())
}

/** A call of LibreChat's API as the signed-in user. Throws AppError; `not_signed_in` when there is no session. */
export async function api(method, path, body, { raw = false, signal } = {}) {
  let t = await token()
  if (!t) throw new AppError('not_signed_in', 'nobody is signed in: call sign_in first (register_account creates an account)')
  const send = () =>
    fetch(path, {
      method,
      signal,
      headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  let r = await send()
  if (r.status === 401) {
    t = await token(true)
    if (!t) throw new AppError('not_signed_in', 'the session has ended: call sign_in')
    r = await send()
  }
  if (raw) return r
  const text = await r.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!r.ok) {
    const message = (data && (data.message || data.error)) || text || r.statusText
    throw new AppError(r.status === 404 ? 'not_found' : 'librechat_error', `LibreChat answered ${r.status}: ${String(typeof message === 'string' ? message : JSON.stringify(message)).slice(0, 300)}`)
  }
  return data
}

/** A route change of the web client's router, without loading a new document. */
export function go(path) {
  if (location.pathname + location.search === path) return
  history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
}

/** Sets the value of an input the web client controls (React), as typing does. */
export function typeInto(el, value) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

export async function waitFor(test, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await test()
    if (v) return v
    if (Date.now() - t0 > ms) throw new AppError('timeout', what)
    await sleep(150)
  }
}

// The web client keeps what it fetched (conversations, presets, models) in a query cache. After the
// adapter changes something through the API, the lists on the screen would stay as they were until the
// client happens to fetch again. The cache object is found once, in the tree of the client's components,
// and asked to refetch; when it is not found nothing happens (the data is right, the list is merely late).
let queryClient
function findQueryClient() {
  if (queryClient) return queryClient
  try {
    const root = document.getElementById('root')
    const key = root && Object.keys(root).find((k) => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'))
    let fiber = key ? root[key] : null
    const seen = new Set()
    const stack = fiber ? [fiber] : []
    for (let n = 0; stack.length && n < 4000; n++) {
      fiber = stack.pop()
      if (!fiber || seen.has(fiber)) continue
      seen.add(fiber)
      const c = fiber.memoizedProps && fiber.memoizedProps.client
      if (c && typeof c.invalidateQueries === 'function' && typeof c.getQueryCache === 'function') return (queryClient = c)
      if (fiber.sibling) stack.push(fiber.sibling)
      if (fiber.child) stack.push(fiber.child)
    }
  } catch {}
  return undefined
}

/** Asks the web client to fetch its lists again (all of them, or those whose key starts with one of `keys`). */
export function refresh(keys) {
  const c = findQueryClient()
  if (!c) return false
  try {
    if (!keys) c.invalidateQueries()
    else
      for (const k of keys) {
        c.invalidateQueries({ queryKey: [k] })
        // a list nobody is looking at right now (the presets menu while it is closed) is only marked
        // as old by that, and LibreChat does not fetch such a list again when the menu opens: fetch it now
        Promise.resolve(c.refetchQueries({ queryKey: [k], type: 'inactive' })).catch(() => {})
      }
    return true
  } catch {
    return false
  }
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** The text of a message as LibreChat stores it (plain text, or a list of content parts). */
export function messageText(m) {
  if (!m) return ''
  if (Array.isArray(m.content)) {
    const t = m.content.map((p) => (p && p.type === 'text' ? (typeof p.text === 'string' ? p.text : (p.text && p.text.value) || '') : '')).join('')
    if (t) return t
  }
  return typeof m.text === 'string' ? m.text : ''
}

export const NO_PARENT = '00000000-0000-0000-0000-000000000000'
