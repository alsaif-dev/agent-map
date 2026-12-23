// node .github/trial/open.mjs <name> <program> [plugin folder]: opens the app with made-up sessions and takes
// pictures of the screen. Fails where the app ends by itself, where on Linux its window is never shown, or
// where the folder it connects the plugin from is missing.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const [name, program, plugin] = process.argv.slice(2)
const isLinux = process.platform === 'linux'
const isWindows = process.platform === 'win32'
const { now, sessions } = JSON.parse(readFileSync('.github/trial/sessions.json', 'utf8'))
const home = homedir()
const folder = `${home}/.agent-map/sessions`
mkdirSync(folder, { recursive: true })
mkdirSync('pictures', { recursive: true })

/** The same sessions as if they were running now. */
const shift = Date.now() - now
const moved = value =>
  Array.isArray(value) ? value.map(moved)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, moved(one)]))
  : typeof value === 'number' && value > 1e12 ? value + shift
  : value
const write = () => {
  for (const session of sessions) {
    writeFileSync(`${folder}/${session.sessionId}.json`, JSON.stringify({ ...moved(session), updatedAt: Date.now() }))
  }
}
write()
const writing = setInterval(write, 1000)

const wait = ms => new Promise(done => setTimeout(done, ms))
const read = (command, args) => {
  const { stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 })
  return error ? `${command}: ${error.message}` : `${stdout}${stderr}`
}

function open(more = {}) {
  const app = spawn(resolve(program), { stdio: 'inherit', detached: !isWindows, env: { ...process.env, USERPROFILE: home, ...more } })
  app.ended = null
  app.on('error', error => (app.ended = String(error)))
  app.on('exit', (code, signal) => (app.ended = `exit ${code ?? signal}`))
  return app
}

/** The app and all it started. */
function close(app) {
  if (!app.pid || app.ended) return
  if (isWindows) spawnSync('taskkill', ['/T', '/F', '/PID', String(app.pid)], { timeout: 30_000 })
  else try { process.kill(-app.pid, 'SIGKILL') } catch {}
}

const mapState = () => /Map State: (\w+)/.exec(read('xwininfo', ['-name', 'Agent Map']))?.[1] ?? 'no window'

function picture(which) {
  const file = resolve('pictures', `${name}-${which}.png`)
  const options = { timeout: 60_000 }
  if (process.platform === 'darwin') execFileSync('screencapture', ['-x', file], options)
  else if (isLinux) execFileSync('import', ['-window', 'root', file], options)
  else {
    const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
      $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bitmap = New-Object System.Drawing.Bitmap $area.Width, $area.Height
      [System.Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
      $bitmap.Save($env:PICTURE)`
    execFileSync('powershell', ['-NoProfile', '-Command', script], { ...options, env: { ...process.env, PICTURE: file } })
  }
}

/** Why a window is not shown: what the app is waiting in, and which setting would have shown it. */
async function diagnose(app) {
  console.log(read('xwininfo', ['-root', '-tree']))
  console.log(read('ps', ['-eLo', 'pid,tid,ppid,stat,wchan:32,comm']).split('\n').filter(line => /PID|agent|WebKit|bwrap|xdg|dbus|openbox/i.test(line)).join('\n'))
  const pid = read('pgrep', ['-n', 'agent-map']).trim()
  if (pid) console.log(read('sudo', ['gdb', '-p', pid, '-batch', '-ex', 'thread apply all bt 25']))
  close(app)
  for (const more of [
    {},
    { WEBKIT_DISABLE_DMABUF_RENDERER: '1' },
    { WEBKIT_DISABLE_COMPOSITING_MODE: '1' },
    { GTK_USE_PORTAL: '0', GDK_DEBUG: 'no-portals' },
    { WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1' },
  ]) {
    await wait(2_000)
    const again = open(more)
    await wait(12_000)
    console.log(`With ${JSON.stringify(more)}: ${again.ended ?? mapState()}`)
    close(again)
  }
}

// The window manager first, so that the app's window is not asked for before anything can show it.
const desktop = isLinux && spawn('openbox', { stdio: 'inherit' })
if (desktop) await wait(3_000)
const app = open()
for (const which of ['first', 'later']) {
  await wait(10_000)
  try { picture(which) } catch (error) { console.log(`No picture: ${error.message}`) }
}

const failures = []
if (app.ended) failures.push(`The app ended by itself: ${app.ended}`)
if (isLinux && !app.ended && mapState() !== 'IsViewable') {
  failures.push(`The window is not shown: ${mapState()}`)
  await diagnose(app)
}
if (plugin) {
  for (const file of ['.claude-plugin/marketplace.json', 'mod/.claude-plugin/plugin.json', 'mod/hooks/register.ts']) {
    if (!existsSync(join(plugin, file))) failures.push(`Missing: ${join(plugin, file)}`)
  }
  if (existsSync(plugin)) console.log(`${plugin}: ${readdirSync(plugin, { recursive: true }).join(', ')}`)
}
clearInterval(writing)
console.log(failures.join('\n') || 'The app was still open after 20 seconds.')
close(app)
if (desktop) desktop.kill()
process.exit(failures.length ? 1 : 0)
