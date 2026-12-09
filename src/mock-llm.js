// The built-in demo model: a tiny service that speaks the OpenAI chat-completions protocol and needs no
// network and no key. LibreChat lists it as the endpoint "Demo" (see src/config.ts), so a message can be
// sent and its reply seen arriving piece by piece on a machine that has no model service at all.
//
// It does not think. It answers a few simple things itself (the time, sums, a greeting) and otherwise
// says what it received and how to connect a real model.
//
// Started by src/server.ts as a child process: `bun mock-llm.js`. Listens on 127.0.0.1, on a free port
// the system picks, and prints that port as its first line.
import { createServer } from 'node:http'

const MODELS = ['demo-echo', 'demo-fast']
const DELAY = { 'demo-echo': 45, 'demo-fast': 12 }

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).join('')
  return ''
}

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i] && messages[i].role === 'user') return textOf(messages[i].content).trim()
  return ''
}

function isChinese(s) {
  return /[一-鿿]/.test(s)
}

// LibreChat asks the model for a conversation title with a prompt of its own; answer with a short title
// made from the user's first words instead of an essay.
function titleRequest(messages, body) {
  const all = messages.map((m) => textOf(m.content)).join('\n')
  if (!/title/i.test(all)) return null
  if (!/(concise|short|brief|5-word|five-word|5 words|generate|provide|write)[^\n]{0,80}title|title[^\n]{0,60}(conversation|above|following)/i.test(all)) return null
  const m = all.match(/(?:^|\n)\s*(?:User|Human|user)\s*:\s*([^\n]+)/)
  const source = (m ? m[1] : lastUser(messages)).replace(/["'`]/g, '').trim()
  const words = isChinese(source) ? source.slice(0, 16) : source.split(/\s+/).slice(0, 6).join(' ')
  const title = (words || 'Demo conversation').slice(0, 48)
  if (Array.isArray(body.tools) && body.tools.length) return { tool: body.tools[0], title }
  return { title }
}

function sum(q) {
  const m = q.match(/(-?\d+(?:\.\d+)?)\s*([+\-*x×/÷])\s*(-?\d+(?:\.\d+)?)/)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[3])
  const op = m[2]
  const v = op === '+' ? a + b : op === '-' ? a - b : op === '/' || op === '÷' ? (b === 0 ? NaN : a / b) : a * b
  if (!Number.isFinite(v)) return null
  return `${m[1]} ${op} ${m[3]} = ${Math.round(v * 1e6) / 1e6}`
}

function reply(messages, model) {
  const q = lastUser(messages)
  const zh = isChinese(q) || !q
  const system = messages.find((m) => m && m.role === 'system')
  const sys = system ? textOf(system.content).trim() : ''
  const turns = messages.filter((m) => m && m.role === 'user').length
  const parts = []
  const s = sum(q)
  if (zh) {
    if (/^(你好|您好|嗨|hello|hi)/i.test(q)) parts.push('你好！')
    if (s) parts.push(`算出来是：${s}。`)
    if (/几点|时间|日期|今天/.test(q)) parts.push(`现在是 ${new Date().toLocaleString('zh-CN')}。`)
    parts.push(`我是随应用自带的演示模型（${model}），不联网，也不会真正思考，用来确认“发消息、流式回复、保存会话”这条路是通的。`)
    parts.push(`这是你在本会话里的第 ${turns} 条消息，内容是：“${q.slice(0, 400)}”。`)
    if (sys) parts.push(`本次对话带有系统提示（预设或自定义指令）：“${sys.slice(0, 200)}”。`)
    parts.push('要得到真正的回答，请点左下角的 ⊕ 按钮（Dopame 扩展功能）→“模型服务”，填入一个兼容 OpenAI 接口的服务地址和密钥，保存后在模型菜单里选它。')
  } else {
    if (/^(hello|hi|hey)\b/i.test(q)) parts.push('Hello!')
    if (s) parts.push(`That comes to: ${s}.`)
    if (/\b(time|date|today)\b/i.test(q)) parts.push(`It is now ${new Date().toISOString()}.`)
    parts.push(`I am the demo model that ships inside this app (${model}). I work offline and I do not really think: I am here to show that sending a message, streaming a reply and saving the conversation all work.`)
    parts.push(`This is message number ${turns} from you in this conversation. You wrote: "${q.slice(0, 400)}".`)
    if (sys) parts.push(`This conversation carries a system prompt (from a preset or custom instructions): "${sys.slice(0, 200)}".`)
    parts.push('For real answers, press the ⊕ button at the bottom left (Dopame extras) > "Model services", enter the address and key of an OpenAI-compatible service, save, then pick it in the model menu.')
  }
  return parts.join('\n\n')
}

// pieces of a few characters, so the reply visibly arrives in steps
function pieces(text) {
  const out = []
  const re = /\s+|[一-鿿　-〿＀-￯]{1,2}|[^\s一-鿿　-〿＀-￯]+/g
  let m
  while ((m = re.exec(text))) out.push(m[0])
  return out
}

const tokens = (s) => Math.max(1, Math.ceil(s.length / 3))

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 20 * 1024 * 1024) {
        reject(new Error('body too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = createServer(async (req, res) => {
  try {
    const path = (req.url || '/').split('?')[0].replace(/\/+$/, '')
    if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
      return json(res, 200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', created: 0, owned_by: 'demo' })) })
    }
    if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
      let body
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        return json(res, 400, { error: { message: 'the request body is not JSON', type: 'invalid_request_error' } })
      }
      const messages = Array.isArray(body.messages) ? body.messages : []
      const model = MODELS.includes(body.model) ? body.model : MODELS[0]
      const id = 'chatcmpl-demo-' + Date.now().toString(36)
      const created = Math.floor(Date.now() / 1000)
      const title = titleRequest(messages, body)
      const text = title ? title.title : reply(messages, model)
      const usage = { prompt_tokens: tokens(messages.map((m) => textOf(m.content)).join(' ')), completion_tokens: tokens(text), total_tokens: 0 }
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
      const toolCall =
        title && title.tool && title.tool.function
          ? [{ index: 0, id: 'call_demo_title', type: 'function', function: { name: title.tool.function.name, arguments: JSON.stringify({ title: title.title }) } }]
          : null

      if (!body.stream) {
        const message = toolCall ? { role: 'assistant', content: null, tool_calls: toolCall.map(({ index, ...c }) => c) } : { role: 'assistant', content: text }
        return json(res, 200, { id, object: 'chat.completion', created, model, choices: [{ index: 0, message, finish_reason: toolCall ? 'tool_calls' : 'stop' }], usage })
      }

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
      let open = true
      res.on('close', () => (open = false))
      const send = (delta, finish, extra) =>
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish || null }], ...(extra || {}) })}\n\n`)
      send({ role: 'assistant', content: '' })
      if (toolCall) {
        send({ tool_calls: toolCall })
        send({}, 'tool_calls')
      } else {
        const delay = title ? 0 : DELAY[model] || 30
        for (const p of pieces(text)) {
          if (!open) return
          send({ content: p })
          if (delay) await sleep(delay)
        }
        send({}, 'stop')
      }
      if (body.stream_options && body.stream_options.include_usage) {
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage })}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    json(res, 404, { error: { message: `no such route: ${req.method} ${path}`, type: 'invalid_request_error' } })
  } catch (e) {
    try {
      json(res, 500, { error: { message: String((e && e.message) || e), type: 'server_error' } })
    } catch {}
  }
})

server.listen(0, '127.0.0.1', () => {
  const a = server.address()
  console.log(typeof a === 'object' && a ? a.port : 0)
})
process.on('SIGTERM', () => process.exit(0))
