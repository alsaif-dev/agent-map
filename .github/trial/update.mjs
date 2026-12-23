// An update from an older build to a newer one, as a person's copy would take it. Both are built to trust a
// key made for this and a server on the computer that updates; only these two builds do.
//   node .github/trial/update.mjs                        builds both and updates, on one computer
//   node .github/trial/update.mjs build <folder> [target]  builds both; the key is gone when it ends
//   node .github/trial/update.mjs run <folder>            updates, with what `build` left
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { config, latest, namesOf, stage } from '../../scripts/release-files.mjs'

const OLD = '0.9.0'
const NEW = '0.9.1'
const ADDRESS = 'http://127.0.0.1:47123'
const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const system = isWindows ? 'windows' : isMac ? 'darwin' : 'linux'
const [task = 'all', folder, target] = process.argv.slice(2)
// What is built is for the target, where one is told; what runs is for this computer.
const arch = target?.split('-')[0] ?? (process.arch === 'arm64' ? 'aarch64' : 'x86_64')
const platform = `${system}-${arch}`
const work = resolve(folder ?? join(process.env.RUNNER_TEMP, 'update'))
const app = version => ({ ...config(), version })
const [oldName] = namesOf(platform, app(OLD))
const [newName] = namesOf(platform, app(NEW))
const old = join(work, OLD)
const served = join(work, NEW)

if (task !== 'run') {
  mkdirSync(work, { recursive: true })
  const sh = command => execSync(command, { stdio: ['ignore', 'inherit', 'inherit'], timeout: 1_800_000 })
  const tauri = 'npx --yes @tauri-apps/cli@2.13.1'
  const key = join(work, 'trial.key')
  sh(`${tauri} signer generate -w "${key}" -p trial --ci`)
  const updater = {
    pubkey: readFileSync(`${key}.pub`, 'utf8').trim(),
    endpoints: [`${ADDRESS}/latest.json`],
    dangerousInsecureTransportProtocol: true,
  }
  const trusting = version => ({ ...app(version), plugins: { updater: { ...config().plugins.updater, ...updater } } })
  const bundle = join('src-tauri/target', target ?? '', 'release/bundle')
  for (const version of [OLD, NEW]) {
    const file = join(work, `${version}.json`)
    writeFileSync(file, JSON.stringify({ version, plugins: { updater } }))
    sh(`${tauri} build --config "${file}" ${target ? `--target ${target}` : ''} -- --locked`)
    stage(platform, bundle, join(work, version), 'trial', trusting(version))
  }
  sh(`${tauri} signer sign -f "${key}" -p trial --app-version ${NEW} "${join(served, newName)}"`)
  latest(served, ADDRESS, trusting(NEW), [platform])
  // Only the signatures go on.
  rmSync(key)
  if (task === 'build') process.exit(0)
}

// Installed as a person would have it.
let program, version
if (isWindows) {
  execFileSync(join(old, oldName), ['/S'], { timeout: 180_000 })
  program = join(process.env.LOCALAPPDATA, 'Agent Map', 'agent-map.exe')
  version = () =>
    execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${program}').VersionInfo.ProductVersion`], {
      encoding: 'utf8',
      timeout: 60_000,
    }).trim()
} else if (isMac) {
  rmSync('/Applications/Agent Map.app', { recursive: true, force: true })
  execFileSync('tar', ['-xzf', join(old, oldName), '-C', '/Applications'])
  program = '/Applications/Agent Map.app/Contents/MacOS/agent-map'
  version = () =>
    execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '/Applications/Agent Map.app/Contents/Info.plist'], {
      encoding: 'utf8',
    }).trim()
} else {
  program = join(homedir(), 'Apps', 'Agent Map.AppImage')
  mkdirSync(join(homedir(), 'Apps'), { recursive: true })
  cpSync(join(old, oldName), program)
  chmodSync(program, 0o755)
  // An AppImage tells no version from outside: the file is the new one, byte for byte, or it is not.
  const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
  version = () => (hash(program) === hash(join(served, newName)) ? NEW : OLD)
}
console.log(`Installed ${version()}`)

const asked = []
const server = createServer((request, response) => {
  const wanted = decodeURIComponent(request.url.slice(1))
  asked.push(wanted)
  console.log(`Asked for ${wanted}`)
  const name = readdirSync(served).find(one => one.replaceAll(' ', '.') === wanted)
  response.writeHead(name ? 200 : 404)
  response.end(name ? readFileSync(join(served, name)) : '')
}).listen(47123, '127.0.0.1')

const running = () =>
  isWindows
    ? spawnSync('tasklist', ['/FI', 'IMAGENAME eq agent-map.exe'], { encoding: 'utf8', timeout: 30_000 }).stdout.includes('agent-map.exe')
    : spawnSync('pgrep', ['-x', 'agent-map'], { timeout: 30_000 }).status === 0

spawn(program, ['--update'], { stdio: 'inherit', detached: !isWindows })
// Done when the file was fetched and latest.json asked for once more: by the new app, started again.
const isThrough = () => {
  const fetched = asked.indexOf(newName.replaceAll(' ', '.'))
  return fetched >= 0 && asked.indexOf('latest.json', fetched) >= 0
}
const until = Date.now() + 240_000
while (!isThrough() && Date.now() < until) await new Promise(done => setTimeout(done, 2_000))
await new Promise(done => setTimeout(done, 5_000))

const failures = []
if (!isThrough()) failures.push(`the new app did not start and look again; asked: ${asked.join(', ')}`)
if (!version().startsWith(NEW)) failures.push(`installed is ${version()}, not ${NEW}`)
if (!running()) failures.push('no app is running afterwards')
console.log(failures.length ? `FAILED: ${failures.join('; ')}` : `Updated from ${OLD} to ${NEW} and started again.`)
if (isWindows) spawnSync('taskkill', ['/F', '/IM', 'agent-map.exe'], { timeout: 30_000 })
else spawnSync('pkill', ['-KILL', '-x', 'agent-map'], { timeout: 30_000 })
server.close()
process.exit(failures.length ? 1 : 0)
