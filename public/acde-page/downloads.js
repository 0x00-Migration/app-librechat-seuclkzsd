// Downloads. A Dopame page cannot download: the system refuses it ("page.download is not supported"), so
// LibreChat's "Export" of a conversation, of a preset and the like did nothing. LibreChat makes such a
// file in the page (a blob: or data: link with a file name) and "clicks" the link; this module takes
// that click and writes the file into the user's Documents folder instead (Documents/LibreChat/<name>),
// then says where it went.
import { L } from './api.js'

function note(text, bad) {
  let box = document.getElementById('acde-download-note')
  if (!box) {
    box = document.createElement('div')
    box.id = 'acde-download-note'
    box.setAttribute('role', 'status')
    box.setAttribute('aria-live', 'polite')
    document.body.appendChild(box)
  }
  box.textContent = text
  box.className = bad ? 'bad' : ''
  box.hidden = false
  clearTimeout(note.timer)
  note.timer = setTimeout(() => (box.hidden = true), 8000)
}

const safeName = (name) => (String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim() || 'download').slice(0, 120)

async function save(href, name) {
  const file = safeName(name)
  try {
    const { fs } = await import('acde:fs')
    const bytes = new Uint8Array(await (await fetch(href)).arrayBuffer())
    // do not replace a file that is already there: add -2, -3 … before the extension
    let path = `LibreChat/${file}`
    const dot = file.lastIndexOf('.')
    for (let n = 2; n < 100; n++) {
      const exists = await fs.stat('documents', path).then(() => true, () => false)
      if (!exists) break
      path = `LibreChat/${dot > 0 ? `${file.slice(0, dot)}-${n}${file.slice(dot)}` : `${file}-${n}`}`
    }
    await fs.writeFile('documents', path, bytes, { mkdirs: true })
    note(L(`Saved: Documents/${path}`, `已保存到：文档/${path}`))
  } catch (e) {
    note(L(`Could not save ${file}: ${(e && e.message) || e}`, `保存 ${file} 失败：${(e && e.message) || e}`), true)
  }
}

const ours = (a) => a instanceof HTMLAnchorElement && a.hasAttribute('download') && /^(blob:|data:)/.test(a.href)

// a link the page "clicks" itself (most often one that is not even in the document)
const click = HTMLAnchorElement.prototype.click
HTMLAnchorElement.prototype.click = function () {
  if (ours(this)) return void save(this.href, this.getAttribute('download'))
  return click.call(this)
}
// a link the user clicks
window.addEventListener(
  'click',
  (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[download]') : null
    if (!a || !ours(a)) return
    e.preventDefault()
    void save(a.href, a.getAttribute('download'))
  },
  true,
)
