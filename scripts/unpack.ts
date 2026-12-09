// Unpacks the programs that ship inside the app from the archives in prebuilt/ into vendor/ (which
// acde.config.jsonc lists in backend.files):
//
//   vendor/librechat     LibreChat's server, its built packages and web client, and its production
//                        dependencies: upstream at the pinned version with patches/ applied, built by
//                        scripts/build-upstream.sh
//   vendor/meilisearch   Meilisearch, the official linux-amd64 release binary
//
// and copies the files of LibreChat's built web client (scripts, styles, fonts, images) into public/, the
// folder acdev packs as the app's own pages: Dopame loads module scripts only from files of the package,
// not from the backend, and LibreChat's web client is made of module scripts. (index.html is not copied:
// the backend sends it, with the adapter's tags added. public/acde-page/ is the adapter's own.)
//
// Runs on `bun install` (postinstall) and by hand with `bun run unpack`. It needs no network: the archives
// are in the repository, cut into parts (prebuilt/<name>.tar.zst.00, .01, ...) so that no file is large.
// Each archive is checked against the SHA-256 in prebuilt/SHA256SUMS before anything is unpacked, and
// vendor/ only ever holds complete folders (a folder is filled under another name and renamed at the end).
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmodSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'

const ROOT = join(import.meta.dir, '..')
const PREBUILT = join(ROOT, 'prebuilt')
const VENDOR = join(ROOT, 'vendor')

/** name -> sha256 of the whole archive (its parts joined) */
function sums(): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of readFileSync(join(PREBUILT, 'SHA256SUMS'), 'utf8').split('\n')) {
    const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim())
    if (m) out.set(m[2], m[1])
  }
  return out
}

function parts(name: string): string[] {
  const list = readdirSync(PREBUILT)
    .filter((f) => f.startsWith(name + '.') && /^\d+$/.test(f.slice(name.length + 1)))
    .sort()
  if (!list.length) throw new Error(`unpack: prebuilt/${name}.* is missing (is the checkout complete?)`)
  return list.map((f) => join(PREBUILT, f))
}

/** the parts of an archive, one after the other */
function joined(files: string[]): Readable {
  return Readable.from(
    (async function* () {
      for (const f of files) for await (const chunk of createReadStream(f, { highWaterMark: 1 << 20 })) yield chunk as Buffer
    })(),
  )
}

async function sha256(files: string[]): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of joined(files)) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Unpacks a .tar.zst (given as its parts) into dir, which must be empty. */
function untar(files: string[], dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tar = spawn('tar', ['-xf', '-', '-C', dir], { stdio: ['pipe', 'inherit', 'inherit'] })
    tar.on('error', (e) => reject(new Error(`unpack: tar could not be started: ${e.message}`)))
    tar.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`unpack: tar ended with code ${code}`))))
    const z = createZstdDecompress()
    z.on('error', (e) => reject(new Error(`unpack: the archive is damaged: ${e.message}`)))
    tar.stdin.on('error', () => {}) // tar's exit code says what went wrong
    joined(files).pipe(z).pipe(tar.stdin)
  })
}

// Dopame OS runs an app's backend in a sandbox that has no /lib64/ld-linux-x86-64.so.2, the dynamic
// loader every ordinary Linux program names in its ELF header: starting such a program fails with "No
// such file or directory". The system's loader is still reachable there, under another path. So the
// loader path inside Meilisearch is rewritten to LOADER_LINK (not longer than the original, so the bytes
// are replaced in place), and the backend makes that path a link to the loader it finds when it starts
// (prepareLoader in src/server.ts).
const LOADER_ORIGINAL = '/lib64/ld-linux-x86-64.so.2'
const LOADER_LINK = '/tmp/librechat-acde/ld.so'
const REV = 'r1'
const CLIENT_REV = 'c1'

function patchLoader(file: string) {
  const b = readFileSync(file)
  const from = Buffer.from(LOADER_ORIGINAL + '\0', 'latin1')
  const at = b.subarray(0, 8192).indexOf(from)
  if (at < 0) throw new Error(`unpack: ${file}: no ${LOADER_ORIGINAL} in its ELF header`)
  const to = Buffer.alloc(from.length) // NUL padded
  to.write(LOADER_LINK, 'latin1')
  to.copy(b, at)
  writeFileSync(file, b)
}

const stampFile = (name: string) => join(VENDOR, `.${name}.version`)
const stamped = (name: string, want: string, check: string) => existsSync(check) && existsSync(stampFile(name)) && readFileSync(stampFile(name), 'utf8').trim() === want

async function unpack(name: string, archive: string, check: string, after?: (dir: string) => void) {
  const want = sums().get(archive)
  if (!want) throw new Error(`unpack: prebuilt/SHA256SUMS has no line for ${archive}`)
  const final = join(VENDOR, name)
  if (stamped(name, `${want} ${REV}`, join(final, check))) return console.log(`unpack: ${name} is in vendor/`)
  const files = parts(archive)
  const got = await sha256(files)
  if (got !== want) throw new Error(`unpack: ${archive}: SHA-256 is ${got}, expected ${want} (is the checkout complete?)`)
  const staging = join(VENDOR, `.${name}-staging`)
  rmSync(staging, { recursive: true, force: true })
  rmSync(final, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  console.log(`unpack: unpacking ${name} ...`)
  await untar(files, staging)
  after?.(staging)
  renameSync(staging, final)
  writeFileSync(stampFile(name), `${want} ${REV}\n`)
  console.log(`unpack: ${name} is in vendor/`)
}

/** public/ = the adapter's own acde-page/ plus the files of vendor/librechat/client/dist (without index.html) */
function mirrorClient() {
  const dist = join(VENDOR, 'librechat', 'client', 'dist')
  const pub = join(ROOT, 'public')
  const stamp = join(pub, '.client.version')
  const want = readFileSync(stampFile('librechat'), 'utf8').trim() + ' ' + CLIENT_REV
  if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === want) return console.log('unpack: the web client is in public/')
  mkdirSync(pub, { recursive: true })
  for (const name of readdirSync(pub)) if (name !== 'acde-page') rmSync(join(pub, name), { recursive: true, force: true })
  // not copied: index.html (the backend sends it), the service worker (Dopame pages have none) and the
  // pre-compressed copies (.br, .gz) LibreChat's own server would send
  const skip = (name: string) => /\.(br|gz)$/.test(name) || /^(index\.html|acde-page|sw\.js|sw-heal\.js|registerSW\.js)$/.test(name) || name.startsWith('workbox-')
  for (const name of readdirSync(dist)) {
    if (skip(name)) continue
    cpSync(join(dist, name), join(pub, name), { recursive: true, filter: (src) => !/\.(br|gz)$/.test(src) })
  }
  writeFileSync(stamp, want + '\n')
  console.log('unpack: the web client is in public/')
}

mkdirSync(VENDOR, { recursive: true })
await unpack('librechat', 'librechat.tar.zst', 'api/server/index.js')
mirrorClient()
await unpack('meilisearch', 'meilisearch.tar.zst', 'meilisearch', (dir) => {
  patchLoader(join(dir, 'meilisearch'))
  chmodSync(join(dir, 'meilisearch'), 0o755)
})
