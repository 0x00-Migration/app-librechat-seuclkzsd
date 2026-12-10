// Sets up the MongoDB bridge (scripts/mongo-bridge.js) as a systemd user service. Runs at the end of
// `bun install` (see package.json), on the machine itself, as the user who installs the app.
//
// What it does, all inside the user's home folder and without root:
//   - copies mongo-bridge.js to ~/.local/share/librechat-dopame/
//   - writes ~/.config/systemd/user/librechat-mongodb-bridge.service
//   - enables and starts that service: it listens on
//     ~/.local/share/acde/apps/librechat/mongodb-bridge.sock and relays to 127.0.0.1:27017
//
// It is skipped (and says so) when LIBRECHAT_NO_BRIDGE is set, in CI, and where there is no systemd user
// session. Nothing here can make `bun install` fail: without the bridge the app still finds a MongoDB
// that is reachable in one of the other ways the README lists.
//
// To remove it:  bun scripts/bridge.ts remove
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const UNIT = 'librechat-mongodb-bridge.service'
const home = homedir()
const dataHome = process.env.XDG_DATA_HOME || join(home, '.local', 'share')
const configHome = process.env.XDG_CONFIG_HOME || join(home, '.config')
const program = join(dataHome, 'librechat-dopame', 'mongo-bridge.js')
const unitFile = join(configHome, 'systemd', 'user', UNIT)
const socket = join(dataHome, 'acde', 'apps', 'librechat', 'mongodb-bridge.sock')
const say = (text: string) => console.log(`bridge: ${text}`)
const systemctl = (...args: string[]) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })

function remove() {
  systemctl('disable', '--now', UNIT)
  rmSync(unitFile, { force: true })
  systemctl('daemon-reload')
  rmSync(join(dataHome, 'librechat-dopame'), { recursive: true, force: true })
  rmSync(socket, { force: true })
  say('removed the MongoDB bridge service')
}

function install() {
  if (process.env.LIBRECHAT_NO_BRIDGE) return say('skipped (LIBRECHAT_NO_BRIDGE is set)')
  if (process.env.CI) return say('skipped (CI)')
  if (process.platform !== 'linux') return say('skipped (not Linux)')
  if (systemctl('show-environment').status !== 0) return say('skipped: no systemd user session here (systemctl --user does not answer). The app then needs a MongoDB it can reach by itself; see "服务" in the README.')
  // the Bun the service runs with: the system's own if there is one (it stays in place across updates)
  const bun = ['/run/current-system/sw/bin/bun', '/usr/bin/bun', '/usr/local/bin/bun'].find((p) => existsSync(p)) || process.execPath
  mkdirSync(join(dataHome, 'librechat-dopame'), { recursive: true })
  copyFileSync(join(import.meta.dir, 'mongo-bridge.js'), program)
  mkdirSync(join(configHome, 'systemd', 'user'), { recursive: true })
  writeFileSync(
    unitFile,
    `[Unit]
Description=LibreChat for Dopame OS: MongoDB bridge (a socket file in the app's data folder, relayed to 127.0.0.1:27017)

[Service]
ExecStart=${bun} ${program} ${socket} 127.0.0.1 27017
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`,
  )
  systemctl('daemon-reload')
  const r = systemctl('enable', '--now', UNIT)
  systemctl('restart', UNIT)
  if (r.status !== 0) return say(`the service could not be started: ${(r.stderr || '').trim().slice(0, 300)}`)
  say(`a user service now relays ${socket} to this machine's MongoDB at 127.0.0.1:27017, so that the app (which Dopame OS keeps off the machine's 127.0.0.1) can reach it.`)
  say(`service: ${UNIT} (systemctl --user status ${UNIT}); remove it with: bun scripts/bridge.ts remove`)
}

try {
  if (process.argv[2] === 'remove') remove()
  else install()
} catch (e) {
  say(`not set up: ${(e as Error).message}`)
}
