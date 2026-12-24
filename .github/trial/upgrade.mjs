// node .github/trial/upgrade.mjs <new installer>: installs the latest published release on Windows, gives it
// a history, connects it, updates it with the new installer run as the app's updater runs one, and looks at
// what is left. For a GitHub runner only: it removes the installed app and the app's own folder. Needs
// `claude` on PATH and CLAUDE_CONFIG_DIR set to a folder of its own.
// The published app is used only as far as every release has: it is opened, closed and connected by
// Claude's own commands, as 1.0.3 knows no flag but --disconnect.
// Not proved: that the published app finds, fetches and checks the update and starts the installer itself;
// the Connect button; that a signed-in session feeds the map after the update; how the window looks; that
// settings and start with Windows are kept; Windows 10 or 11 as people have them, or ARM.
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { config, isNewer, isSigned } from '../../scripts/release-files.mjs'
import { dayOf, emptyHistory, record } from '../../ui/history.js'

if (!process.env.GITHUB_ACTIONS || process.platform !== 'win32') throw new Error('Only for a Windows runner of GitHub')
if (!process.env.CLAUDE_CONFIG_DIR) throw new Error('CLAUDE_CONFIG_DIR is not set')

const RELEASES = 'https://github.com/alsaif-dev/agent-map/releases'
const setup = resolve(process.argv[2])
const app = config()
const fetched = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
// What the app's own updater reads: the version of the latest release and where its installer is.
const published = JSON.parse(await fetched(`${RELEASES}/latest/download/latest.json`))
if (!isNewer(app.version, published.version)) {
  console.log(`::warning::Update from the published release NOT tried: ${published.version} is not older than this build, ${app.version}. Raise the version to try it.`)
  process.exit(0)
}
const { url, signature } = published.platforms['windows-x86_64']
assert.ok(url.startsWith(`${RELEASES}/download/`), url)
const bytes = await fetched(url)
assert.ok(isSigned(bytes, signature, app.plugins.updater.pubkey), 'the published installer is not signed with the app’s key')
const old = join(mkdtempSync(join(tmpdir(), 'published-')), 'setup.exe')
writeFileSync(old, bytes)

const installed = join(process.env.LOCALAPPDATA, 'Agent Map')
const program = join(installed, 'agent-map.exe')
const folder = join(homedir(), '.agent-map')
const wait = ms => new Promise(done => setTimeout(done, ms))
const powershell = (script, env) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 180_000, env: { ...process.env, ...env } }).trim()
const running = () =>
  spawnSync('tasklist', ['/FI', 'IMAGENAME eq agent-map.exe'], { encoding: 'utf8', timeout: 30_000 }).stdout.includes('agent-map.exe')
const closeAll = () => spawnSync('taskkill', ['/T', '/F', '/IM', 'agent-map.exe'], { timeout: 30_000 })
const hasWindow = () =>
  powershell('@(Get-Process agent-map -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count') !== '0'
/** Whether the port answers within half a minute. */
async function answers() {
  for (let i = 0; i < 15; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(2_000) }).then(one => one.ok, () => false)) return true
    await wait(2_000)
  }
  return false
}
/** What an expression comes to in the app's page, by a WebView2 started with a port to ask. */
const PORT = 9222
async function inPage(expression) {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json()
  const socket = new WebSocket(list.find(one => one.type === 'page').webSocketDebuggerUrl)
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
  const answer = new Promise(done => (socket.onmessage = message => done(JSON.parse(message.data))))
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  const { result } = await answer
  socket.close()
  return result.result.value
}
/** The version of the program, and of every entry under which Windows lists the app as installed. */
const versions = () => ({
  program: powershell('(Get-Item -LiteralPath $env:PROGRAM).VersionInfo.ProductVersion', { PROGRAM: program }),
  entries: powershell(`
    $lists = 'HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node'
    Get-ItemProperty ($lists | ForEach-Object { "$_\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*" }) -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -eq 'Agent Map' } | ForEach-Object { $_.DisplayVersion }`)
    .split(/\r?\n/),
})
const isConnected = () =>
  JSON.parse(execSync('claude plugin list --json', { encoding: 'utf8', timeout: 120_000 }))
    .some(one => one.id === 'session-panel@agent-map' && one.scope === 'user' && one.enabled)

// The copy an earlier step installed goes first, so that the published one is all there is.
closeAll()
const uninstall = join(installed, 'uninstall.exe')
if (existsSync(uninstall)) {
  // `_?=` keeps the uninstaller from handing over to a copy of itself and ending before it is done.
  powershell('Start-Process -FilePath $env:PROGRAM -ArgumentList "/S _?=$env:FOLDER" -Wait', { PROGRAM: uninstall, FOLDER: installed })
}
rmSync(installed, { recursive: true, force: true })
rmSync(folder, { recursive: true, force: true })

execFileSync(old, ['/S'], { timeout: 180_000 })
assert.equal(versions().program, published.version)
console.log(`Installed the published ${published.version}`)

// Made up, and recent enough for the app to keep all of it.
const yesterday = Date.now() - 86_400_000
const used = { usd: 1.5, tokens: 1000 }
const history = {
  ...emptyHistory(yesterday - 86_400_000),
  days: { [dayOf(yesterday)]: { 'made-up project': { '': used, Explore: used } } },
  seen: { 'made-up-session': { at: yesterday, startedAt: yesterday, total: 3, own: 1.5, past: 0, runs: {} } },
}
assert.equal(record(history, [], Date.now()), history, 'the made-up history is not one the app keeps as it is')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'history.json'), JSON.stringify(history))
function isIntact() {
  const found = JSON.parse(readFileSync(join(folder, 'history.json'), 'utf8'))
  assert.deepEqual(found, history)
  assert.deepEqual(readdirSync(folder).filter(name => name.startsWith('history.damaged')), [])
}

// What the published app's Connect button runs, with the copy of the mod it installed.
const mod = join(installed, 'claude')
assert.ok(existsSync(join(mod, 'mod')), `the published app has no copy of the mod in ${mod}`)
for (const command of [`claude plugin marketplace add "${mod}"`, 'claude plugin install session-panel@agent-map --scope user']) {
  execSync(command, { cwd: homedir(), stdio: 'inherit', timeout: 180_000 })
}
assert.ok(isConnected(), 'the published copy of the mod did not connect')

const first = spawn(program, { stdio: 'ignore' })
await wait(20_000)
assert.equal(first.exitCode, null, 'the published app ended by itself')
assert.ok(hasWindow(), 'the published app has no window')
closeAll()
await wait(5_000)
isIntact()

// As the app's updater runs it, with `installMode` passive: no questions, and the app started afterwards.
execFileSync(setup, ['/P', '/UPDATE', '/R', '/ARGS'], { stdio: 'ignore', timeout: 300_000 })
const until = Date.now() + 60_000
while (!running() && Date.now() < until) await wait(2_000)
assert.ok(running(), 'the installer did not start the new app')
await wait(20_000)
assert.ok(running(), 'the new app did not stay open')
assert.ok(hasWindow(), 'the new app has no window')

const after = versions()
assert.ok(after.program.startsWith(app.version), `installed is ${after.program}, not ${app.version}`)
assert.deepEqual(after.entries, [app.version], 'there is not one installed entry, of the new version')
isIntact()
assert.ok(isConnected(), 'the plugin is not connected after the update')
assert.ok(existsSync(join(mod, 'mod', 'hooks', 'register.ts')), 'the connected copy of the mod is gone')

// The file being as it was does not say the new app can read it: its own history screen does. Opened anew,
// with a port to ask, which the installer's start of it could not be given.
closeAll()
await wait(5_000)
spawn(program, { stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` } })
await wait(20_000)
assert.ok(running() && hasWindow(), 'the updated app did not open again')
// On GitHub's Windows 2025 the port never opens, not even for a program that was never updated (open.mjs
// says "No screen pictures" there too). Windows 2022 has to answer.
const isDeaf = process.env.ImageOS?.startsWith('win25') && !(await answers())
if (isDeaf) console.log('::warning::The history screen was NOT looked at after the update: WebView2 opens no port here.')
else {
  const shown = await inPage(`(document.getElementById('usage').click(), {
    projects: [...document.querySelectorAll('#history option')].map(one => one.value),
    empty: document.querySelector('#history .empty').textContent,
  })`)
  assert.ok(shown.projects.includes('made-up project'), `the new app's history shows: ${JSON.stringify(shown)}`)
  assert.equal(shown.empty, '')
}
isIntact()
closeAll()
console.log(`Updated the published ${published.version} to ${app.version}: one entry, history ${isDeaf ? '' : 'read and '}kept, connection kept, the app stayed open.`)
