// A notice over the page while LibreChat starts, and a readable message when something it needs is missing.
//
// A classic script at the top of <body>, so it runs at once. The index.html the backend sends has no tag
// for LibreChat's own entry module (its address is in <meta name="acde-entry">): this script adds the tag
// when the backend says LibreChat's server is up, so the web client does not start against a server that
// cannot answer yet.
//
// MongoDB is not part of this app (its licence does not allow that): it is installed on the machine. When
// it does not answer, the notice says so, and lets the user point the app at another address.
;(function () {
  'use strict'
  var zh = (navigator.language || 'en').toLowerCase().indexOf('zh') === 0
  var t = zh
    ? {
        starting: '正在启动 LibreChat…',
        first: '首次启动要初始化数据库和搜索索引，会久一点。',
        seconds: ' 秒',
        mongoTitle: '连不上 MongoDB',
        mongoText: 'LibreChat 把账号和会话存在 MongoDB 里。MongoDB 不随本应用打包，需要先在本机安装并启动（MongoDB 社区版 6.0 及以上，mongod 服务）。连上后本页会自动继续，不用重开应用。',
        mongoBoxed: 'Dopame OS 让应用在自己的网络里运行，应用访问不到本机的 127.0.0.1；安装本应用时（bun install）会设置一个桥接服务，把默认地址上的 MongoDB 接进来，所以通常只要启动 MongoDB 就行。\n如果 MongoDB 已在运行却仍连不上：\n· 检查桥接服务：systemctl --user status librechat-mongodb-bridge（没有的话，在本应用的源码目录运行 bun run bridge）\n· 或让 MongoDB 把套接字文件放进本应用的数据目录：mongod --unixSocketPrefix {DATA} …\n· 或让 MongoDB 也监听本机网卡地址：mongod --bind_ip_all …',
        mongoTried: '已尝试：',
        mongoUsing: '当前连接地址：',
        mongoLabel: 'MongoDB 连接地址',
        mongoSave: '保存并重新连接',
        mongoDefault: '恢复默认地址',
        failed: 'LibreChat 没有启动成功',
        retry: '重试',
        saving: '正在保存…',
      }
    : {
        starting: 'Starting LibreChat…',
        first: 'The first start sets up the database and the search index; it takes a little longer.',
        seconds: ' s',
        mongoTitle: 'MongoDB cannot be reached',
        mongoText: 'LibreChat keeps accounts and conversations in MongoDB. MongoDB is not part of this app: install and start it on this machine first (MongoDB Community 6.0 or later, the mongod service). This page goes on by itself once it answers; the app need not be reopened.',
        mongoBoxed: 'Dopame OS runs an app in a network of its own: the app cannot reach this machine\'s 127.0.0.1. Installing this app (bun install) sets up a bridge service that brings in a MongoDB on its default address, so starting MongoDB is normally all it takes.\nIf MongoDB is running and still not reached:\n- check the bridge service: systemctl --user status librechat-mongodb-bridge (if it is not there, run "bun run bridge" in this app\'s source folder)\n- or let MongoDB put its socket file into this app\'s data folder: mongod --unixSocketPrefix {DATA} ...\n- or let MongoDB listen on the machine\'s network address too: mongod --bind_ip_all ...',
        mongoTried: 'Tried: ',
        mongoUsing: 'Address in use: ',
        mongoLabel: 'MongoDB address',
        mongoSave: 'Save and reconnect',
        mongoDefault: 'Use the default address',
        failed: 'LibreChat did not start',
        retry: 'Retry',
        saving: 'Saving…',
      }
  var DEFAULT_URI = 'mongodb://127.0.0.1:27017/LibreChat'

  function el(tag, props, children) {
    var e = document.createElement(tag)
    for (var k in props || {}) {
      if (k === 'text') e.textContent = props[k]
      else if (k === 'class') e.className = props[k]
      else e.setAttribute(k, props[k])
    }
    ;(children || []).forEach(function (c) { e.appendChild(c) })
    return e
  }

  var title = el('h1', { id: 'acde-start-title' })
  var detail = el('p', { id: 'acde-start-detail' })
  var error = el('p', { class: 'err', role: 'alert' })
  var input = el('input', { id: 'acde-mongo-uri', type: 'text', name: 'mongoUri', autocomplete: 'off', spellcheck: 'false' })
  var save = el('button', { type: 'submit', text: t.mongoSave })
  var reset = el('button', { type: 'button', class: 'plain', text: t.mongoDefault })
  var form = el('form', { 'aria-label': t.mongoLabel }, [el('label', { for: 'acde-mongo-uri', text: t.mongoLabel }), input, save, reset])
  var retry = el('button', { type: 'button', text: t.retry })
  retry.style.display = 'none'
  var box = el('div', { id: 'acde-start-notice', role: 'status', 'aria-live': 'polite', 'aria-labelledby': 'acde-start-title' }, [el('div', { class: 'box' }, [title, detail, error, form, retry])])
  // the stylesheet may not be there yet when this runs
  box.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483000;display:none;align-items:center;justify-content:center;background:#0d0d0d;color:#ececec;font:16px/1.6 system-ui,sans-serif;text-align:center'
  document.body.appendChild(box)

  var shownUri = ''
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, body: j } })
    })
  }
  function setUri(uri) {
    error.textContent = ''
    save.disabled = true
    save.textContent = t.saving
    post('/acde/mongo', { mongoUri: uri })
      .then(function (r) { if (!r.ok) error.textContent = (r.body && r.body.error) || 'error' })
      .catch(function (e) { error.textContent = String((e && e.message) || e) })
      .then(function () {
        save.disabled = false
        save.textContent = t.mongoSave
      })
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault()
    setUri(input.value)
  })
  reset.addEventListener('click', function () {
    input.value = DEFAULT_URI
    setUri(DEFAULT_URI)
  })
  retry.addEventListener('click', function () {
    retry.disabled = true
    post('/acde/retry').catch(function () {}).then(function () { retry.disabled = false })
  })

  // This machine's own addresses, for the backend (it cannot see them from the app's network): a MongoDB
  // that listens on one of them is reached through the system proxy.
  function reportAddresses() {
    import('acde:network')
      .then(function (m) { return (m.network || m.default || m).state() })
      .then(function (state) {
        var list = ((state && state.devices) || []).map(function (d) { return d && d.ip4 }).filter(Boolean)
        if (list.length) return post('/acde/addresses', { addresses: list })
      })
      .catch(function () {})
  }
  reportAddresses()

  // LibreChat's web client, started once
  var started = false
  function startClient() {
    if (started) return
    started = true
    var meta = document.querySelector('meta[name="acde-entry"]')
    var src = meta && meta.getAttribute('content')
    if (!src) return console.error('[librechat-app] index.html names no entry module')
    var tag = document.createElement('script')
    tag.type = 'module'
    tag.crossOrigin = 'anonymous'
    tag.src = src
    document.head.appendChild(tag)
  }

  var n = 0
  var done = false
  function tick() {
    fetch('/acde/status', { cache: 'no-store' })
      .then(function (r) { return r.json() })
      .catch(function () { return { state: 'starting' } })
      .then(function (s) {
        window.__acdeStatus = s
        if (s.state === 'ready') {
          startClient()
          box.style.display = 'none'
          // LibreChat can be started again later (a model service was added, MongoDB went away): keep
          // watching, but slowly, and only show the notice again when it is not ready
          done = true
          n = 0
          return setTimeout(tick, 3000)
        }
        // while LibreChat restarts under a running page (model services changed), the page that asked
        // shows its own progress; the full-page notice is for the first start and for failures
        if (done && s.state === 'starting' && n < 40 && window.__acdeQuietRestart) {
          n++
          return setTimeout(tick, 500)
        }
        box.style.display = 'flex'
        if (s.state === 'mongo') {
          if (n++ % 10 === 0) reportAddresses()
          title.textContent = t.mongoTitle
          detail.textContent =
            t.mongoText +
            (s.sandboxed ? '\n\n' + t.mongoBoxed.replace('{DATA}', s.dataDir || '') : '') +
            '\n\n' + t.mongoUsing + (s.mongoUri || '') +
            (s.mongoTried && s.mongoTried.length ? '\n' + t.mongoTried + s.mongoTried.join('、') : '')
          form.style.display = 'block'
          retry.style.display = 'none'
          if (shownUri !== s.mongoUri && document.activeElement !== input) {
            shownUri = s.mongoUri
            input.value = s.mongoUri && s.mongoUri.indexOf(':***@') < 0 ? s.mongoUri : ''
          }
        } else if (s.state === 'stopped') {
          title.textContent = t.failed
          detail.textContent = s.message || ''
          form.style.display = 'block'
          retry.style.display = 'inline-block'
          if (!input.value && document.activeElement !== input) input.value = s.mongoUri && s.mongoUri.indexOf(':***@') < 0 ? s.mongoUri : ''
        } else {
          title.textContent = t.starting
          detail.textContent = (n >= 8 ? t.first + '\n' : '') + (n ? n + t.seconds : '')
          form.style.display = 'none'
          retry.style.display = 'none'
          error.textContent = ''
          n++
        }
        setTimeout(tick, 1000)
      })
  }
  tick()

  // The adapter's page module (actions for the system agent, names, added features) is loaded from here,
  // at the top of <body>, so that it registers the actions while LibreChat is still starting.
  import('/acde-page/boot.js').catch(function (e) {
    console.warn('[librechat-app] page module not loaded:', e && e.message)
  })
})()
