// What a person does in LibreChat's pages, done through LibreChat's API with the same session: list the
// models, send a message and follow the streamed reply, search, presets. Used by the actions the system
// agent can call (actions.js) and by the added features (features.js).
import { AppError, NO_PARENT, api, go, messageText, refresh, token, uuid } from './api.js'

/** The model services of this LibreChat and their models, in the order of the model menu. */
export async function listEndpoints() {
  const [eps, models] = await Promise.all([api('GET', '/api/endpoints'), api('GET', '/api/models')])
  return Object.entries(eps || {})
    .filter(([name]) => !['agents', 'assistants', 'azureAssistants'].includes(name))
    .sort((a, b) => (a[1].order ?? 99) - (b[1].order ?? 99))
    .map(([name, info]) => ({
      endpoint: name,
      kind: info.type === 'custom' ? 'custom' : 'built-in',
      // true: LibreChat asks each user for their own key before this service can be used
      needsUserKey: !!info.userProvide,
      models: Array.isArray(models && models[name]) ? models[name] : [],
    }))
}

export async function listPresets() {
  const list = (await api('GET', '/api/presets')) || []
  return list.map(presetOut)
}

export const presetOut = (p) => ({
  presetId: p.presetId,
  title: p.title || '',
  endpoint: p.endpoint || '',
  model: p.model || '',
  instructions: p.promptPrefix || '',
  ...(typeof p.temperature === 'number' ? { temperature: p.temperature } : {}),
})

export async function findPreset(nameOrId) {
  const list = (await api('GET', '/api/presets')) || []
  const want = String(nameOrId).trim().toLowerCase()
  const hit = list.find((p) => p.presetId === nameOrId) || list.find((p) => (p.title || '').trim().toLowerCase() === want) || list.find((p) => (p.title || '').toLowerCase().includes(want))
  if (!hit) throw new AppError('not_found', `no preset named "${nameOrId}" (list_presets shows the presets there are)`)
  return hit
}

export const convoOut = (c) => ({ conversationId: c.conversationId, title: c.title || '', endpoint: c.endpoint || '', model: c.model || '', updatedAt: c.updatedAt || c.createdAt || '' })

export async function listConversations(limit = 25, search) {
  const q = new URLSearchParams({ limit: String(limit) })
  if (search) q.set('search', search)
  const r = await api('GET', `/api/convos?${q}`)
  return ((r && r.conversations) || []).map(convoOut)
}

export async function findConversation(a) {
  if (a.conversationId) {
    if (!/^[0-9a-fA-F-]{8,64}$/.test(String(a.conversationId))) throw new AppError('bad_argument', 'conversationId is not a conversation id')
    return api('GET', `/api/convos/${a.conversationId}`)
  }
  const want = String(a.title || '').trim().toLowerCase()
  if (!want) throw new AppError('bad_argument', 'conversationId or title is required')
  const r = await api('GET', '/api/convos?limit=100')
  const list = (r && r.conversations) || []
  const hit = list.find((c) => (c.title || '').trim().toLowerCase() === want) || list.find((c) => (c.title || '').toLowerCase().includes(want))
  if (!hit) throw new AppError('not_found', `no conversation titled "${a.title}" (list_conversations shows what there is)`)
  return hit
}

export async function messagesOf(conversationId) {
  const list = (await api('GET', `/api/messages/${conversationId}`)) || []
  return Array.isArray(list) ? list : []
}

// what a preset or a conversation carries besides the service and the model
const PARAMS = ['promptPrefix', 'modelLabel', 'temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'maxContextTokens', 'max_tokens', 'maxOutputTokens', 'topP', 'topK']

/**
 * Sends one message and follows the reply to its end.
 * a: { text, endpoint?, model?, conversationId?, preset? (a preset object) }
 * onText(replySoFar) is called as the reply grows. Returns { conversationId, title, endpoint, model, reply }.
 */
export async function sendMessage(a, { onText, signal, show = true } = {}) {
  const services = await listEndpoints()
  let convo = null
  let parent = NO_PARENT
  if (a.conversationId) {
    convo = await findConversation({ conversationId: a.conversationId })
    const msgs = await messagesOf(a.conversationId)
    if (msgs.length) parent = msgs.slice().sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt))).pop().messageId
  }
  const source = a.preset || convo || {}
  const endpoint = a.endpoint || source.endpoint || (services.find((s) => !s.needsUserKey && s.models.length) || services[0] || {}).endpoint
  const service = services.find((s) => s.endpoint === endpoint) || services.find((s) => s.endpoint.toLowerCase() === String(endpoint).toLowerCase())
  if (!service) throw new AppError('not_found', `no model service named "${endpoint}" (list_models shows the services and their models)`)
  const model = a.model || (source.endpoint === service.endpoint ? source.model : '') || service.models[0]
  if (!model) throw new AppError('not_found', `the model service "${service.endpoint}" offers no model`)
  if (service.models.length && !service.models.includes(model)) throw new AppError('not_found', `"${service.endpoint}" has no model "${model}"; it has: ${service.models.slice(0, 30).join(', ')}`)

  const body = {
    text: a.text,
    endpoint: service.endpoint,
    ...(service.kind === 'custom' ? { endpointType: 'custom' } : {}),
    model,
    conversationId: a.conversationId || null,
    parentMessageId: parent,
    messageId: uuid(),
    isContinued: false,
    isEdited: false,
    isRegenerate: false,
    isTemporary: false,
  }
  for (const k of PARAMS) if (source[k] !== undefined && source[k] !== null && source[k] !== '') body[k] = source[k]
  if (a.instructions) body.promptPrefix = a.instructions

  const started = await api('POST', `/api/agents/chat/${encodeURIComponent(service.endpoint)}`, body, { signal })
  if (!started || !started.streamId) throw new AppError('librechat_error', `LibreChat did not start the reply: ${JSON.stringify(started).slice(0, 200)}`)
  const conversationId = started.conversationId || a.conversationId
  // the window shows the conversation; LibreChat's client attaches to the same running reply
  if (show && conversationId) go(`/c/${conversationId}`)

  const r = await api('GET', `/api/agents/chat/stream/${encodeURIComponent(started.streamId)}`, undefined, { raw: true, signal })
  if (!r.ok || !r.body) throw new AppError('librechat_error', `LibreChat answered ${r.status} to the reply stream`)
  const reader = r.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let reply = ''
  let final = null
  let failure = ''
  const onBlock = (block) => {
    let event = 'message'
    let data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (!data) return
    let j
    try {
      j = JSON.parse(data)
    } catch {
      return
    }
    if (event === 'error') return void (failure = String((j && (j.message || j.error || j.text)) || data).slice(0, 400))
    if (j.final) return void (final = j)
    if (j.event === 'on_message_delta') {
      const parts = (j.data && j.data.delta && j.data.delta.content) || []
      const piece = parts.map((p) => (p && p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('')
      if (piece) {
        reply += piece
        if (onText) onText(reply)
      }
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let at
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      onBlock(buffer.slice(0, at))
      buffer = buffer.slice(at + 2)
    }
    if (final || failure) break
  }
  try {
    reader.cancel()
  } catch {}
  if (failure) throw new AppError('model_error', `the reply failed: ${failure}`)
  const response = final && final.responseMessage
  if (response && response.error) throw new AppError('model_error', `the model service answered with an error: ${messageText(response).slice(0, 400)}`)
  refresh(['allConversations', 'messages', 'conversation'])
  return {
    conversationId,
    title: (final && (final.title || (final.conversation && final.conversation.title))) || '',
    endpoint: service.endpoint,
    model,
    reply: (response && messageText(response)) || reply,
    ...(final ? {} : { note: 'the reply stream ended without its final event; the text is what had arrived' }),
  }
}

/** Messages and conversations that contain the words (LibreChat's own search, served by Meilisearch). */
export async function search(query, limit = 20) {
  const q = encodeURIComponent(query)
  const [m, c] = await Promise.all([api('GET', `/api/messages?search=${q}`), api('GET', `/api/convos?search=${q}&limit=${limit}`)])
  const messages = ((m && m.messages) || []).slice(0, limit).map((x) => {
    const text = messageText(x)
    const at = text.toLowerCase().indexOf(query.toLowerCase())
    const from = Math.max(0, (at < 0 ? 0 : at) - 60)
    return {
      conversationId: x.conversationId,
      conversationTitle: x.title || '',
      from: x.isCreatedByUser ? 'user' : x.sender || 'assistant',
      excerpt: (from ? '…' : '') + text.slice(from, from + 200).replace(/\s+/g, ' ') + (text.length > from + 200 ? '…' : ''),
    }
  })
  const byId = new Map()
  for (const x of (c && c.conversations) || []) byId.set(x.conversationId, convoOut(x))
  for (const x of messages) if (!byId.has(x.conversationId)) byId.set(x.conversationId, { conversationId: x.conversationId, title: x.conversationTitle })
  return { query, conversations: [...byId.values()], messages }
}

export { token }
