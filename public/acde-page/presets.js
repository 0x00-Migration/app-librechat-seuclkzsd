// A "New preset" button in LibreChat's presets menu.
//
// LibreChat offers "Save as preset" inside the presets menu only while there are no presets; once there
// is one, the only way to make another is the Parameters side panel, which neither a newcomer nor the
// system agent finds from a menu that is called Presets. This module adds a button to that menu that
// opens a small form (name, model service, model, custom instructions) and creates the preset through
// LibreChat's own API; the menu then lists it, and one click on it uses it.
import { L, api, refresh } from './api.js'
import { listEndpoints } from './chat.js'

function el(tag, props, children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'text') e.textContent = v
    else if (k === 'class') e.className = v
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (v !== false && v !== undefined) e.setAttribute(k, v === true ? '' : v)
  }
  for (const c of [].concat(children || [])) if (c) e.appendChild(c)
  return e
}

// what the conversation on the screen uses now (LibreChat keeps it in the page's storage)
function current() {
  try {
    const c = JSON.parse(localStorage.getItem('lastConversationSetup_0') || 'null')
    if (c && typeof c.endpoint === 'string') return { endpoint: c.endpoint, model: typeof c.model === 'string' ? c.model : '' }
  } catch {}
  return {}
}

let dialog
async function open() {
  if (dialog) dialog.remove()
  const msg = el('p', { class: 'acde-msg', role: 'status', 'aria-live': 'polite' })
  const name = el('input', { id: 'acde-preset-name', type: 'text', required: true, maxlength: '100', autocomplete: 'off' })
  const service = el('select', { id: 'acde-preset-service' })
  const model = el('select', { id: 'acde-preset-model' })
  const instructions = el('textarea', { id: 'acde-preset-instructions', rows: '3', maxlength: '8000' })
  const create = el('button', { type: 'submit', text: L('Create preset', '创建预设') })
  const cancel = el('button', { type: 'button', class: 'plain', text: L('Cancel', '取消'), onclick: () => dialog.close() })
  const field = (input, label) => el('div', { class: 'acde-field' }, [el('label', { for: input.id, text: label }), input])
  let services = []
  const fillModels = () => {
    const s = services.find((x) => x.endpoint === service.value)
    model.replaceChildren(...((s && s.models) || []).map((m) => el('option', { value: m, text: m })))
  }
  service.addEventListener('change', fillModels)
  dialog = el('dialog', { id: 'acde-preset-new', class: 'acde-dlg', 'aria-labelledby': 'acde-preset-title' }, [
    el('header', {}, [el('h2', { id: 'acde-preset-title', text: L('New preset', '新建预设') })]),
    el(
      'form',
      {
        class: 'acde-body',
        'aria-label': L('New preset', '新建预设'),
        onsubmit: async (e) => {
          e.preventDefault()
          const title = name.value.trim()
          if (!title) return
          create.disabled = true
          try {
            const s = services.find((x) => x.endpoint === service.value)
            const body = { title, endpoint: service.value, ...(s && s.kind === 'custom' ? { endpointType: 'custom' } : {}), model: model.value }
            if (instructions.value.trim()) body.promptPrefix = instructions.value.trim()
            await api('POST', '/api/presets', body)
            refresh(['presets'])
            dialog.close()
            toast(L(`Preset "${title}" created. Open Presets and click it to use it.`, `预设“${title}”已创建。点“预设”，再点它即可选用。`))
          } catch (err) {
            msg.textContent = String((err && err.message) || err)
            msg.className = 'acde-msg bad'
          }
          create.disabled = false
        },
      },
      [
        field(name, L('Preset name', '预设名')),
        field(service, L('Model service', '模型服务')),
        field(model, L('Model', '模型')),
        field(instructions, L('Custom instructions (optional): sent with every message of this preset', '自定义指令（可不填）：用这个预设时随每条消息发给模型')),
        el('div', { class: 'acde-buttons' }, [create, cancel]),
        msg,
      ],
    ),
  ])
  document.body.appendChild(dialog)
  dialog.showModal()
  name.focus()
  try {
    services = (await listEndpoints()).filter((s) => s.models.length)
    const now = current()
    service.replaceChildren(...services.map((s) => el('option', { value: s.endpoint, text: s.endpoint + (s.needsUserKey ? L(' (needs your key)', '（需要你的密钥）') : '') })))
    if (services.some((s) => s.endpoint === now.endpoint)) service.value = now.endpoint
    fillModels()
    if (now.model && [...model.options].some((o) => o.value === now.model)) model.value = now.model
  } catch (err) {
    msg.textContent = String((err && err.message) || err)
    msg.className = 'acde-msg bad'
  }
}

function toast(text) {
  let box = document.getElementById('acde-download-note')
  if (!box) {
    box = el('div', { id: 'acde-download-note', role: 'status', 'aria-live': 'polite' })
    document.body.appendChild(box)
  }
  box.textContent = text
  box.className = ''
  box.hidden = false
  setTimeout(() => (box.hidden = true), 8000)
}

// the presets menu is built when it opens: put the button in each time
function place() {
  const item = document.querySelector('[data-testid^="preset-item"]')
  const menu = item && item.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')
  if (!menu || menu.querySelector('#acde-preset-add')) return
  const button = el('button', { id: 'acde-preset-add', type: 'button', text: L('+ New preset', '＋ 新建预设'), 'aria-label': L('New preset', '新建预设'), onclick: () => void open() })
  const first = item.closest('[data-flip-id]') || item.parentElement
  ;(first.parentElement || menu).insertBefore(button, first.parentElement ? first : null)
}
new MutationObserver(place).observe(document.documentElement, { childList: true, subtree: true })
