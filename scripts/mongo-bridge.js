// The MongoDB bridge: a relay between a socket file in the app's data folder and this machine's MongoDB.
//
//   bun mongo-bridge.js <socket file> [host] [port]        (default 127.0.0.1 27017)
//
// Why it exists: Dopame OS runs an app in a network of its own, so the app cannot connect to the
// machine's 127.0.0.1, where MongoDB listens by default; the one place the app and the machine both see
// is the app's data folder. This program runs on the machine itself (as a systemd user service that
// scripts/bridge.ts sets up when the app is installed), listens on a socket file in that folder and
// hands every connection to MongoDB, byte for byte. It reads and changes nothing. Only the user it runs
// as can open the socket file (mode 600).
//
// When MongoDB does not answer, a connection is closed at once: the app takes that as "not there yet".
import { createServer, connect } from 'node:net'
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const [file, host = '127.0.0.1', portText = '27017'] = process.argv.slice(2)
const port = Number(portText)
if (!file || !Number.isInteger(port)) {
  console.error('usage: mongo-bridge.js <socket file> [host] [port]')
  process.exit(2)
}

mkdirSync(dirname(file), { recursive: true })
rmSync(file, { force: true })

const server = createServer({ pauseOnConnect: true }, (client) => {
  client.on('error', () => {})
  const up = connect({ host, port })
  up.once('connect', () => {
    up.pipe(client)
    client.pipe(up)
    client.resume()
  })
  up.on('error', () => client.destroy())
  up.on('close', () => client.destroy())
  client.on('close', () => up.destroy())
})
server.on('error', (e) => {
  console.error(`mongo-bridge: ${e.message}`)
  process.exit(1)
})
server.listen(file, () => {
  try {
    chmodSync(file, 0o600)
  } catch {}
  console.log(`mongo-bridge: ${file} -> ${host}:${port}`)
})

// the app's data folder can be removed and made again (the app reset or reinstalled): the socket file
// goes with it. Leave then; systemd starts the bridge again and it makes a new one.
let ino = 0
setInterval(() => {
  try {
    const now = statSync(file).ino
    if (!ino) ino = now
    if (now === ino && existsSync(file)) return
  } catch {}
  process.exit(1)
}, 5000)
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { rmSync(file, { force: true }); process.exit(0) })
