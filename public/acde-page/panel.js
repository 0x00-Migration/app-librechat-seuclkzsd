// The window of the added features: a button at the bottom left of LibreChat's page opens a dialog with
// three tabs (model services, usage statistics, backup). Native elements with names, so that a person
// with a keyboard and the system agent can both use it.
import { L, go, signedIn } from './api.js'
import { addService, listServices, removeService, testService } from './services.js'
import { exportBackup, usageStats } from './features.js'

function el(tag, props, children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'text') e.textContent = v
    else if (k === 'class') e.className = v
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (v !== false && v !== undefined) e.setAttribute(k, v === true ? '' : v)
  }
  for (const c of [].concat(children || [])) if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
  return e
}

const say = (node, text, bad) => {
  node.textContent = text
  node.className = 'acde-msg' + (bad ? ' bad' : '')
}
const why = (e) => String((e && e.message) || e)

// ------------------------------------------------------------------ model services

function servicesTab() {
  const list = el('ul', { class: 'acde-list', 'aria-label': L('Saved model services', '已保存的模型服务') })
  const msg = el('p', { class: 'acde-msg', role: 'status', 'aria-live': 'polite' })
  const field = (id, label, attrs) => {
    const input = el('input', { id, name: id, autocomplete: 'off', spellcheck: 'false', ...attrs })
    return { input, row: el('div', { class: 'acde-field' }, [el('label', { for: id, text: label }), input]) }
  }
  const name = field('acde-svc-name', L('Name in the model menu', '名称（显示在模型菜单里）'), { type: 'text', placeholder: 'My service', required: true, maxlength: '40' })
  const url = field('acde-svc-url', L('Address of the OpenAI-compatible API', '兼容 OpenAI 接口的服务地址'), { type: 'url', placeholder: 'https://api.example.com/v1', required: true })
  const key = field('acde-svc-key', L('API key (empty: keep the saved one)', 'API 密钥（留空则沿用已保存的）'), { type: 'password' })
  const models = field('acde-svc-models', L('Models, comma separated (empty: ask the service)', '模型名，逗号分隔（留空则向服务查询）'), { type: 'text', placeholder: 'model-a, model-b' })
  const value = () => ({ name: name.input.value.trim(), baseURL: url.input.value.trim(), apiKey: key.input.value.trim(), models: models.input.value.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean) })
  const test = el('button', { type: 'button', class: 'plain', text: L('Test connection', '测试连接') })
  const save = el('button', { type: 'submit', text: L('Save and add to the model menu', '保存并加入模型菜单') })
  const busy = (on) => {
    test.disabled = save.disabled = on
  }
  async function load() {
    try {
      const { services, builtInDemo } = await listServices()
      list.replaceChildren()
      if (builtInDemo) list.appendChild(el('li', {}, [el('span', { text: L(`${builtInDemo}: the built-in offline demo model (always there)`, `${builtInDemo}：自带的离线演示模型（始终存在）`) })]))
      for (const s of services) {
        const remove = el('button', {
          type: 'button',
          class: 'plain',
          text: L('Remove', '移除'),
          'aria-label': L(`Remove model service ${s.name}`, `移除模型服务 ${s.name}`),
          onclick: async () => {
            remove.disabled = true
            say(msg, L('Removing; LibreChat is starting again…', '正在移除，LibreChat 正在重新启动…'))
            try {
              await removeService(s.name)
              say(msg, L(`Removed ${s.name}.`, `已移除 ${s.name}。`))
            } catch (e) {
              say(msg, why(e), true)
            }
            load()
          },
        })
        const edit = el('button', {
          type: 'button',
          class: 'plain',
          text: L('Edit', '修改'),
          'aria-label': L(`Edit model service ${s.name}`, `修改模型服务 ${s.name}`),
          onclick: () => {
            name.input.value = s.name
            url.input.value = s.baseURL
            key.input.value = ''
            models.input.value = (s.models || []).join(', ')
            name.input.focus()
          },
        })
        list.appendChild(el('li', {}, [el('span', { text: `${s.name} — ${s.baseURL} — ${s.models && s.models.length ? s.models.join(', ') : L('models asked from the service', '模型向服务查询')}${s.hasKey ? '' : L(' (no key)', '（无密钥）')}` }), edit, remove]))
      }
    } catch (e) {
      say(msg, why(e), true)
    }
  }
  test.addEventListener('click', async () => {
    busy(true)
    say(msg, L('Asking the service for its models…', '正在向服务查询模型列表…'))
    try {
      const r = await testService(value())
      if (r.ok) say(msg, L(`The service answers. Models: ${r.models.slice(0, 20).join(', ') || '(none listed)'}`, `连接成功。模型：${r.models.slice(0, 20).join('、') || '（服务没有列出）'}`))
      else say(msg, L(`Not working: ${r.message}`, `连接失败：${r.message}`), true)
    } catch (e) {
      say(msg, why(e), true)
    }
    busy(false)
  })
  const form = el(
    'form',
    {
      'aria-label': L('Add a model service', '添加模型服务'),
      onsubmit: async (e) => {
        e.preventDefault()
        busy(true)
        say(msg, L('Saving; LibreChat is starting again (about ten seconds)…', '正在保存，LibreChat 正在重新启动（约十秒）…'))
        try {
          const r = await addService(value(), { test: false })
          say(msg, L(`Saved. "${r.saved.name}" is now in the model menu.`, `已保存。“${r.saved.name}”已出现在模型菜单里。`))
          key.input.value = ''
        } catch (err) {
          say(msg, why(err), true)
        }
        busy(false)
        load()
      },
    },
    [name.row, url.row, key.row, models.row, el('div', { class: 'acde-buttons' }, [test, save])],
  )
  const root = el('section', { 'aria-label': L('Model services', '模型服务') }, [
    el('p', { class: 'acde-hint', text: L('Connect any service that speaks the OpenAI API. It appears in the model menu next to Demo. The key stays in this app’s data folder.', '接入任何兼容 OpenAI 接口的模型服务，保存后它出现在模型菜单里，和 Demo 并列。密钥只保存在本应用的数据目录。') }),
    list,
    form,
    msg,
  ])
  return { root, load }
}

// ------------------------------------------------------------------ usage statistics

function statsTab() {
  const out = el('div', { class: 'acde-stats' })
  const msg = el('p', { class: 'acde-msg', role: 'status', 'aria-live': 'polite' })
  const select = el('select', { id: 'acde-stats-days', 'aria-label': L('Period', '统计时段') }, [7, 30, 90, 365].map((d) => el('option', { value: String(d), text: L(`Last ${d} days`, `最近 ${d} 天`), selected: d === 30 })))
  const bars = (title, rows, labelOf, valueOf) => {
    const max = Math.max(1, ...rows.map(valueOf))
    const table = el('table', { class: 'acde-bars', 'aria-label': title }, [
      el('caption', { text: title }),
      el('tbody', {}, rows.map((r) => el('tr', {}, [el('th', { scope: 'row', text: labelOf(r) }), el('td', {}, [el('span', { class: 'bar', style: `width:${Math.round((valueOf(r) / max) * 100)}%` }), el('span', { class: 'n', text: String(valueOf(r)) })])]))),
    ])
    return table
  }
  async function load() {
    say(msg, L('Counting…', '正在统计…'))
    out.replaceChildren()
    try {
      const s = await usageStats(Number(select.value))
      const tiles = [
        [L('Conversations', '会话'), s.conversations],
        [L('Messages sent', '发出的消息'), s.messagesFromUser],
        [L('Replies', '收到的回复'), s.replies],
        [L('Tokens counted', '已计词元'), s.tokens],
      ]
      out.appendChild(el('dl', { class: 'acde-tiles' }, tiles.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: String(v) })])))
      if (s.byModel.length) out.appendChild(bars(L('Replies by model', '各模型的回复数'), s.byModel, (r) => r.model, (r) => r.replies))
      const active = s.byDay.filter((d) => d.messages > 0)
      if (active.length) out.appendChild(bars(L('Messages by day (days with activity)', '每天的消息数（有活动的日子）'), active.slice(-14), (r) => r.day, (r) => r.messages))
      say(msg, s.note || L(`${s.messages} messages in ${s.conversations} conversations.`, `${s.conversations} 个会话，共 ${s.messages} 条消息。`))
    } catch (e) {
      say(msg, why(e), true)
    }
  }
  select.addEventListener('change', load)
  const root = el('section', { 'aria-label': L('Usage statistics', '用量统计') }, [
    el('div', { class: 'acde-field inline' }, [el('label', { for: 'acde-stats-days', text: L('Period', '统计时段') }), select, el('button', { type: 'button', class: 'plain', text: L('Refresh', '刷新'), onclick: load })]),
    out,
    msg,
  ])
  return { root, load }
}

// ------------------------------------------------------------------ backup

function backupTab() {
  const msg = el('p', { class: 'acde-msg', role: 'status', 'aria-live': 'polite' })
  const run = (format) => async (e) => {
    const b = e.currentTarget
    b.disabled = true
    say(msg, L('Reading every conversation…', '正在读取全部会话…'))
    try {
      const r = await exportBackup({ format })
      say(msg, L(`Written: Documents/${r.file} (${r.conversations} conversations, ${r.messages} messages, ${r.bytes} bytes).`, `已写入：文档/${r.file}（${r.conversations} 个会话，${r.messages} 条消息，${r.bytes} 字节）。`))
    } catch (err) {
      say(msg, why(err), true)
    }
    b.disabled = false
  }
  const root = el('section', { 'aria-label': L('Backup', '备份') }, [
    el('p', { class: 'acde-hint', text: L('Writes all your conversations into one file in the Documents folder (Documents/LibreChat). Markdown is for reading; JSON keeps the structure.', '把你的全部会话写成一个文件，放进“文档”文件夹（文档/LibreChat）。Markdown 便于阅读，JSON 保留结构。') }),
    el('div', { class: 'acde-buttons' }, [
      el('button', { type: 'button', text: L('Back up as Markdown', '备份为 Markdown'), onclick: run('markdown') }),
      el('button', { type: 'button', class: 'plain', text: L('Back up as JSON', '备份为 JSON'), onclick: run('json') }),
    ]),
    msg,
  ])
  return { root, load: () => {} }
}

// ------------------------------------------------------------------ open a link

// A Dopame window has no address bar. LibreChat makes links to its own pages ("Share" gives
// http://acde.local/share/<id>; a conversation is /c/<id>): this is where such a link is opened.
function linkTab() {
  const msg = el('p', { class: 'acde-msg', role: 'status', 'aria-live': 'polite' })
  const input = el('input', { id: 'acde-link', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'http://acde.local/share/…' })
  const open = () => {
    const text = input.value.trim()
    let path = ''
    try {
      const u = new URL(text, location.origin)
      if (u.origin === location.origin) path = u.pathname + u.search
    } catch {}
    if (!/^\/(share|c)\/[A-Za-z0-9_-]{6,}/.test(path)) return say(msg, L('That is not a link to a shared page or a conversation of this LibreChat (…/share/<id> or …/c/<id>).', '这不是本应用里共享页面或会话的链接（应为 …/share/<id> 或 …/c/<id>）。'), true)
    dialog.close()
    go(path)
  }
  const root = el('section', { 'aria-label': L('Open a link', '打开链接') }, [
    el('p', { class: 'acde-hint', text: L('The window has no address bar. Paste a link made by "Share" (http://acde.local/share/…) or a conversation link (…/c/…) to open it here. Such links only work inside this app.', '窗口没有地址栏。把“共享”生成的链接（http://acde.local/share/…）或会话链接（…/c/…）粘贴到这里打开。这类链接只在本应用里有效。') }),
    el('form', { 'aria-label': L('Open a link', '打开链接'), style: 'display:block', onsubmit: (e) => { e.preventDefault(); open() } }, [
      el('div', { class: 'acde-field' }, [el('label', { for: 'acde-link', text: L('Link', '链接') }), input]),
      el('div', { class: 'acde-buttons' }, [el('button', { type: 'submit', text: L('Open', '打开') })]),
    ]),
    msg,
  ])
  return { root, load: () => input.focus() }
}

// ------------------------------------------------------------------ the dialog and its button

let dialog
function build() {
  const tabs = [
    { id: 'services', label: L('Model services', '模型服务'), make: servicesTab },
    { id: 'stats', label: L('Usage statistics', '用量统计'), make: statsTab },
    { id: 'backup', label: L('Backup', '备份'), make: backupTab },
    { id: 'link', label: L('Open link', '打开链接'), make: linkTab },
  ]
  const body = el('div', { class: 'acde-body' })
  const buttons = tabs.map((t) =>
    el('button', {
      type: 'button',
      role: 'tab',
      id: `acde-tab-${t.id}`,
      'aria-selected': 'false',
      text: t.label,
      onclick: () => show(t.id),
    }),
  )
  function show(id) {
    tabs.forEach((t, i) => {
      const on = t.id === id
      buttons[i].setAttribute('aria-selected', on ? 'true' : 'false')
      if (on) {
        if (!t.made) t.made = t.make()
        body.replaceChildren(t.made.root)
        t.made.load()
      }
    })
  }
  dialog = el('dialog', { id: 'acde-panel', 'aria-labelledby': 'acde-panel-title' }, [
    el('header', {}, [el('h2', { id: 'acde-panel-title', text: L('Dopame extras', 'Dopame 扩展功能') }), el('button', { type: 'button', class: 'plain', text: L('Close', '关闭'), 'aria-label': L('Close Dopame extras', '关闭 Dopame 扩展功能'), onclick: () => dialog.close() })]),
    el('div', { role: 'tablist', 'aria-label': L('Sections', '分区') }, buttons),
    body,
  ])
  document.body.appendChild(dialog)
  dialog.show_ = show
}

export function openPanel(tab = 'services') {
  if (!dialog) build()
  dialog.show_(tab)
  if (!dialog.open) dialog.showModal()
}

const AUTH_PAGES = /^\/(login|register|forgot-password|reset-password|verify|share)(\/|$)/

function placeButton() {
  const button = el('button', { id: 'acde-panel-button', type: 'button', text: '⊕', title: L('Dopame extras: model services, usage statistics, backup', 'Dopame 扩展功能：模型服务、用量统计、备份'), 'aria-label': L('Dopame extras: model services, usage statistics, backup', 'Dopame 扩展功能：模型服务、用量统计、备份'), onclick: () => openPanel() })
  button.hidden = true
  document.body.appendChild(button)
  // shown once somebody is signed in (the sign-in pages have no use for it)
  const check = async () => {
    const auth = AUTH_PAGES.test(location.pathname)
    button.hidden = auth || !window.__acdeStatus || window.__acdeStatus.state !== 'ready' || !(await signedIn())
  }
  setInterval(check, 2500)
  check()
}
placeButton()
