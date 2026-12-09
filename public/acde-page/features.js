// Added features that read the user's own conversations through LibreChat's API:
//
//   usage statistics   how many conversations and messages, per day and per model (LibreChat has no
//                      such overview)
//   backup             every conversation written into one Markdown or JSON file in the user's
//                      Documents folder (LibreChat exports one conversation at a time, as a browser
//                      download, which a Dopame page does not have)
import { AppError, api, messageText } from './api.js'

async function allConversations(max = 2000) {
  const out = []
  let cursor = ''
  for (let page = 0; page < 100 && out.length < max; page++) {
    const r = await api('GET', `/api/convos?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    out.push(...((r && r.conversations) || []))
    cursor = r && r.nextCursor
    if (!cursor) break
  }
  return out
}

async function messagesOf(conversationId) {
  const list = await api('GET', `/api/messages/${conversationId}`)
  return (Array.isArray(list) ? list : []).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
}

// a few requests at a time: LibreChat's server is one process
async function mapLimit(items, n, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (;;) {
        const i = next++
        if (i >= items.length) return
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

const day = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Counts over the last `days` days (by the day of each message). */
export async function usageStats(days = 30) {
  const since = Date.now() - days * 86400000
  const convos = (await allConversations()).filter((c) => new Date(c.updatedAt || c.createdAt).getTime() >= since)
  // at most the 300 most recent conversations are read message by message
  const read = convos.slice(0, 300)
  const perDay = new Map()
  const perModel = new Map()
  let messages = 0
  let fromUser = 0
  let tokens = 0
  await mapLimit(read, 4, async (c) => {
    for (const m of await messagesOf(c.conversationId)) {
      if (new Date(m.createdAt).getTime() < since) continue
      messages++
      tokens += typeof m.tokenCount === 'number' ? m.tokenCount : 0
      const d = day(m.createdAt)
      perDay.set(d, (perDay.get(d) || 0) + 1)
      if (m.isCreatedByUser) fromUser++
      else {
        const key = `${c.endpoint || m.endpoint || '?'} / ${m.model || c.model || '?'}`
        perModel.set(key, (perModel.get(key) || 0) + 1)
      }
    }
  })
  const byDay = []
  for (let i = days - 1; i >= 0; i--) {
    const d = day(Date.now() - i * 86400000)
    byDay.push({ day: d, messages: perDay.get(d) || 0 })
  }
  return {
    days,
    conversations: convos.length,
    messages,
    messagesFromUser: fromUser,
    replies: messages - fromUser,
    tokens,
    byModel: [...perModel.entries()].map(([model, replies]) => ({ model, replies })).sort((a, b) => b.replies - a.replies),
    byDay,
    ...(convos.length > read.length ? { note: `only the ${read.length} most recently used conversations were read` } : {}),
  }
}

function markdown(user, items) {
  const lines = [`# LibreChat backup`, '', `- Account: ${user.name || ''} <${user.email || ''}>`, `- Written: ${new Date().toISOString()}`, `- Conversations: ${items.length}`, '']
  for (const { convo, messages } of items) {
    lines.push(`## ${convo.title || 'Untitled'}`, '', `- Conversation: ${convo.conversationId}`, `- Model: ${convo.endpoint || ''} / ${convo.model || ''}`, `- Updated: ${convo.updatedAt || ''}`)
    if (convo.promptPrefix) lines.push(`- Instructions: ${String(convo.promptPrefix).replace(/\s+/g, ' ')}`)
    lines.push('')
    for (const m of messages) {
      lines.push(`### ${m.isCreatedByUser ? user.name || 'User' : m.sender || m.model || 'Assistant'} · ${m.createdAt || ''}`, '', messageText(m) || '(no text)', '')
    }
  }
  return lines.join('\n')
}

/** Writes every conversation into one file under Documents/LibreChat. Returns where and how much. */
export async function exportBackup({ format = 'markdown' } = {}) {
  let fs
  try {
    fs = (await import('acde:fs')).fs
  } catch (e) {
    throw new AppError('unsupported', 'this system gives the app no access to the Documents folder')
  }
  const user = await api('GET', '/api/user')
  const convos = await allConversations()
  const items = await mapLimit(convos, 4, async (convo) => ({ convo, messages: await messagesOf(convo.conversationId) }))
  const count = items.reduce((n, x) => n + x.messages.length, 0)
  // local time, as the user's file manager shows it
  const now = new Date()
  const two = (n) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  const name = `librechat-backup-${stamp}.${format === 'json' ? 'json' : 'md'}`
  const text =
    format === 'json'
      ? JSON.stringify(
          {
            app: 'LibreChat',
            written: new Date().toISOString(),
            account: { name: user.name, email: user.email },
            conversations: items.map(({ convo, messages }) => ({
              conversationId: convo.conversationId,
              title: convo.title,
              endpoint: convo.endpoint,
              model: convo.model,
              instructions: convo.promptPrefix || '',
              createdAt: convo.createdAt,
              updatedAt: convo.updatedAt,
              messages: messages.map((m) => ({ messageId: m.messageId, parentMessageId: m.parentMessageId, from: m.isCreatedByUser ? 'user' : 'assistant', sender: m.sender, model: m.model, createdAt: m.createdAt, text: messageText(m) })),
            })),
          },
          null,
          2,
        )
      : markdown(user, items)
  const path = `LibreChat/${name}`
  try {
    await fs.writeFile('documents', path, text, { mkdirs: true })
  } catch (e) {
    throw new AppError('write_failed', `the file could not be written into Documents: ${(e && e.message) || e}`)
  }
  return { folder: 'Documents', file: path, format: format === 'json' ? 'json' : 'markdown', conversations: items.length, messages: count, bytes: new TextEncoder().encode(text).length }
}
