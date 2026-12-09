// The operations the system agent (and other agents) can call, declared in acde.config.jsonc under
// "actions" and answered here. Each one does through LibreChat's API, with the web client's own session,
// what a person does through the pages, and then points the window at the result.
//
// This module is loaded early (from notice.js), before LibreChat's server and web client are up: an
// action called right after the app opens waits for them instead of failing.
import { actions } from 'acde:actions'
import { AppError, api, forgetToken, go, messageText, refresh, serverReady, sleep, status, token, typeInto, waitFor } from './api.js'
import { convoOut, findConversation, findPreset, listConversations, listEndpoints, listPresets, messagesOf, presetOut, search, sendMessage } from './chat.js'
import { addService, listServices, removeService } from './services.js'
import { exportBackup, usageStats } from './features.js'

const ok = (output) => ({ ok: true, output })
const fail = (code, message) => ({ error: { code, message } })

function handle(name, fn) {
  actions.handle(name, async (args, call) => {
    try {
      await serverReady()
      return ok(await fn(args && typeof args === 'object' ? args : {}, call || {}))
    } catch (e) {
      if (e instanceof AppError) return fail(e.code, e.message)
      if (e && e.name === 'AbortError') return fail('cancelled', 'cancelled')
      return fail('failed', String((e && e.message) || e))
    }
  })
}

const str = (v, name, { required = true, max = 200, min = 0 } = {}) => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new AppError('bad_argument', `${name} is required`)
    return ''
  }
  if (typeof v !== 'string' || v.length > max) throw new AppError('bad_argument', `${name} must be a string of at most ${max} characters`)
  if (v.trim().length < min) throw new AppError('bad_argument', `${name} must have at least ${min} characters`)
  return v.trim()
}
const num = (v, name, { min = 0, max = 1e6 } = {}) => {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new AppError('bad_argument', `${name} must be a number from ${min} to ${max}`)
  return v
}

async function me() {
  const u = await api('GET', '/api/user')
  return { name: u.name || '', email: u.email || '' }
}

// ------------------------------------------------------------------ account

handle('get_status', async () => {
  const s = await status()
  const out = { state: s.state, signedIn: false, searchAvailable: !!s.search, demoModelAvailable: !!s.demoModel }
  if (!(await token())) return { ...out, next: 'call sign_in with an existing account, or register_account first and then sign_in' }
  out.signedIn = true
  out.user = await me()
  const [services, presets, convos] = await Promise.all([listEndpoints(), listPresets(), listConversations(10)])
  out.modelServices = services.map((x) => ({ endpoint: x.endpoint, needsUserKey: x.needsUserKey, models: x.models.slice(0, 12), modelCount: x.models.length }))
  out.presets = presets.map((p) => p.title)
  out.recentConversations = convos
  const m = /^\/c\/([0-9a-fA-F-]{8,})$/.exec(location.pathname)
  if (m) out.openConversationId = m[1]
  out.next = 'send_message sends a message (to the demo model unless told otherwise); search_conversations finds earlier ones; create_preset makes a preset and send_message takes it as "preset"'
  return out
})

handle('register_account', async (a) => {
  const name = str(a.name, 'name', { max: 80, min: 3 })
  const email = str(a.email, 'email', { max: 200 })
  const password = str(a.password, 'password', { max: 128, min: 8 })
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('bad_argument', 'email is not an email address')
  const r = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, email, password, confirm_password: password }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new AppError('registration_failed', `LibreChat refused the registration (${r.status}): ${String(j.message || '').slice(0, 300)}`)
  // LibreChat answers the same whether the address was new or already taken; signing in tells
  return { registered: true, email, note: 'if this email already had an account, its old password still applies', next: 'call sign_in with this email and password' }
})

handle('sign_in', async (a) => {
  const email = str(a.email, 'email', { max: 200 })
  const password = str(a.password, 'password', { max: 128 })
  if (await token()) {
    const u = await me()
    if (u.email.toLowerCase() === email.toLowerCase()) return { signedIn: true, user: u, alreadySignedIn: true }
    throw new AppError('already_signed_in', `${u.email} is signed in; call sign_out first to sign in as someone else`)
  }
  // through LibreChat's own sign-in page, so that its web client holds the session too
  if (!/^\/login\/?$/.test(location.pathname)) go('/login')
  const form = await waitFor(() => document.querySelector('form input[name="email"], form input[type="email"]'), 20000, 'the sign-in page did not appear').then((el) => el.closest('form'))
  typeInto(form.querySelector('input[name="email"], input[type="email"]'), email)
  typeInto(form.querySelector('input[name="password"], input[type="password"]'), password)
  await sleep(100)
  const button = form.querySelector('button[type="submit"]') || form.querySelector('button:last-of-type')
  button.click()
  const t0 = Date.now()
  for (;;) {
    await sleep(400)
    forgetToken()
    if (await token()) break
    const alert = document.querySelector('[role="alert"]')
    const text = alert ? alert.textContent.trim() : ''
    if (text && Date.now() - t0 > 1500) throw new AppError('sign_in_failed', `LibreChat did not accept the sign-in: ${text.slice(0, 200)}`)
    if (Date.now() - t0 > 20000) throw new AppError('sign_in_failed', 'the email or the password is wrong (register_account creates an account)')
  }
  return { signedIn: true, user: await me() }
})

handle('sign_out', async () => {
  if (!(await token())) return { signedIn: false }
  await api('POST', '/api/auth/logout', {})
  forgetToken()
  // LibreChat's client keeps the session in memory: only loading the page again makes it forget. In
  // Dopame that restarts LibreChat (about ten seconds); the answer is sent first.
  setTimeout(() => {
    location.href = '/login'
  }, 400)
  return { signedIn: false, note: 'the window reloads and shows the sign-in page in about ten seconds' }
})

// ------------------------------------------------------------------ models and messages

handle('list_models', async () => {
  const services = await listEndpoints()
  return {
    modelServices: services,
    note: 'pass "endpoint" and "model" to send_message. A service with needsUserKey true only works after the user has entered their own key for it in the model menu. "Demo" is the built-in offline demo model.',
  }
})

handle('send_message', async (a, call) => {
  const text = str(a.text !== undefined && a.text !== '' ? a.text : a.message, 'text', { max: 20000 })
  const endpoint = str(a.endpoint, 'endpoint', { required: false, max: 80 })
  const model = str(a.model, 'model', { required: false, max: 200 })
  const conversationId = str(a.conversationId, 'conversationId', { required: false, max: 64 })
  const presetName = str(a.preset, 'preset', { required: false, max: 200 })
  const preset = presetName ? await findPreset(presetName) : undefined
  let last = 0
  const out = await sendMessage(
    { text, endpoint, model, conversationId, preset },
    {
      signal: call.signal,
      onText: (soFar) => {
        // a few times a second is plenty
        if (call.progress && Date.now() - last > 400) {
          last = Date.now()
          try {
            call.progress(undefined, soFar.slice(-120))
          } catch {}
        }
      },
    },
  )
  return { ...out, ...(preset ? { preset: preset.title } : {}) }
})

handle('search_conversations', async (a) => {
  const query = str(a.query, 'query', { max: 200 })
  const s = await status()
  if (!s.search) throw new AppError('search_unavailable', 'the search engine (Meilisearch) did not start; see the app log')
  const out = await search(query, num(a.limit, 'limit', { min: 1, max: 50 }) || 20)
  // show the same search in the window
  try {
    const box = document.querySelector('nav input[type="text"], nav input[type="search"], [role="navigation"] input')
    if (box) {
      box.focus()
      typeInto(box, query)
    }
  } catch {}
  return out
})

handle('list_conversations', async (a) => ({ conversations: await listConversations(num(a.limit, 'limit', { min: 1, max: 100 }) || 25) }))

handle('get_conversation', async (a) => {
  const c = await findConversation(a)
  const msgs = (await messagesOf(c.conversationId)).sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)))
  return {
    ...convoOut(c),
    instructions: c.promptPrefix || '',
    messages: msgs.slice(-50).map((m) => ({ from: m.isCreatedByUser ? 'user' : 'assistant', model: m.model || '', at: m.createdAt, text: messageText(m).slice(0, 4000) })),
  }
})

handle('open_conversation', async (a) => {
  const c = await findConversation(a)
  go(`/c/${c.conversationId}`)
  return { opened: convoOut(c) }
})

// ------------------------------------------------------------------ presets

handle('list_presets', async () => ({ presets: await listPresets() }))

handle('create_preset', async (a) => {
  const title = str(a.title, 'title', { max: 100 })
  const services = await listEndpoints()
  const endpoint = str(a.endpoint, 'endpoint', { required: false, max: 80 }) || (services.find((s) => !s.needsUserKey && s.models.length) || services[0] || {}).endpoint
  const service = services.find((s) => s.endpoint === endpoint)
  if (!service) throw new AppError('not_found', `no model service named "${endpoint}" (list_models shows them)`)
  const model = str(a.model, 'model', { required: false, max: 200 }) || service.models[0]
  if (service.models.length && !service.models.includes(model)) throw new AppError('not_found', `"${service.endpoint}" has no model "${model}"; it has: ${service.models.slice(0, 30).join(', ')}`)
  const existing = (await listPresets()).find((p) => p.title.toLowerCase() === title.toLowerCase())
  if (existing) throw new AppError('already_exists', `a preset titled "${title}" already exists; choose another title, or delete_preset it first`)
  const instructions = str(a.instructions, 'instructions', { required: false, max: 8000 })
  const temperature = num(a.temperature, 'temperature', { min: 0, max: 2 })
  const body = { title, endpoint: service.endpoint, ...(service.kind === 'custom' ? { endpointType: 'custom' } : {}), model }
  if (instructions) body.promptPrefix = instructions
  if (temperature !== undefined) body.temperature = temperature
  const saved = await api('POST', '/api/presets', body)
  refresh(['presets'])
  return { created: presetOut(saved), next: `send_message with "preset": "${title}" uses it` }
})

handle('delete_preset', async (a) => {
  const p = await findPreset(str(a.preset, 'preset', { max: 200 }))
  await api('POST', '/api/presets/delete', { presetId: p.presetId })
  refresh(['presets'])
  return { deleted: p.title }
})

// ------------------------------------------------------------------ added features

handle('list_model_services', async () => ({ ...(await listServices()), note: 'services added in this app (OpenAI-compatible). list_models shows every service with its models.' }))

handle('add_model_service', async (a, call) => {
  const out = await addService(
    {
      name: str(a.name, 'name', { max: 40 }),
      baseURL: str(a.baseURL, 'baseURL', { max: 500 }),
      apiKey: str(a.apiKey, 'apiKey', { required: false, max: 4000 }),
      models: Array.isArray(a.models) ? a.models.map((m) => String(m)) : [],
    },
    { test: a.test !== false, progress: call.progress },
  )
  return out
})

handle('remove_model_service', async (a) => removeService(str(a.name, 'name', { max: 40 })))

handle('get_usage_stats', async (a) => usageStats(num(a.days, 'days', { min: 1, max: 365 }) || 30))

handle('export_backup', async (a) => exportBackup({ format: a.format === 'json' ? 'json' : 'markdown' }))
