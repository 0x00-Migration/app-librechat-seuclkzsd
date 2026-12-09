// Added feature: model services. LibreChat can talk to any OpenAI-compatible service ("custom
// endpoints"), but only when it is written into its configuration file by hand and the server is started
// again. Here that is a form: name, address, key, models. The backend keeps the list (settings.json in
// the app's data directory), writes LibreChat's configuration from it and restarts LibreChat.
import { AppError, refresh, serverReady, sleep } from './api.js'

async function call(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new AppError(r.status === 404 ? 'not_found' : 'bad_argument', String(j.error || j.message || r.statusText))
  return j
}

export async function listServices() {
  const j = await call('GET', '/acde/services')
  return { services: j.services || [], builtInDemo: j.demoEndpoint }
}

/** Asks the service for its models with the given address and key. { ok, models } or { ok: false, message } */
export function testService(service) {
  return call('POST', '/acde/services/test', service)
}

// LibreChat is started again when the list changes; meanwhile the full-page start-up notice stays away
// (notice.js) and the caller shows its own progress
async function restarted(progress) {
  window.__acdeQuietRestart = true
  try {
    for (let i = 0; i < 240; i++) {
      await sleep(500)
      const s = await fetch('/acde/status', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ state: 'starting' }))
      if (s.state === 'ready') break
      if (s.state === 'stopped') throw new AppError('server_stopped', s.message || 'LibreChat did not start again')
      if (progress) {
        try {
          progress(undefined, 'LibreChat is starting again')
        } catch {}
      }
    }
    await serverReady()
  } finally {
    window.__acdeQuietRestart = false
  }
  // the model menu reads these
  refresh(['endpoints', 'models', 'startupConfig'])
}

export async function addService(service, { test = true, progress } = {}) {
  let models = service.models || []
  let tested
  if (test) {
    tested = await testService(service)
    if (!tested.ok) throw new AppError('service_unreachable', `${tested.message}. Nothing was saved (pass "test": false to save it anyway).`)
  }
  const saved = await call('POST', '/acde/services', { ...service, models })
  await restarted(progress)
  return {
    saved: saved.service,
    ...(tested ? { modelsOffered: tested.models.slice(0, 50) } : {}),
    next: `send_message with "endpoint": "${saved.service.name}" and one of its models`,
  }
}

export async function removeService(name) {
  await call('DELETE', `/acde/services?name=${encodeURIComponent(name)}`)
  await restarted()
  return { removed: name }
}
