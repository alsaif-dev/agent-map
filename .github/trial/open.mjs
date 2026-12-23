// node .github/trial/open.mjs <name> <program> [plugin folder]: opens the app with made-up sessions and takes
// pictures of the screen, and on Windows also of the app's own window and screens, whatever covers it. Fails where the app ends by itself, where on Linux its window is never shown, or
// where the folder it connects the plugin from is missing.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pages } from './page.mjs'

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

// WebView2 takes these from outside; no other system's web view is asked.
const PORT = 9222
const DEBUG = isWindows ? { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --disable-features=CalculateNativeWinOcclusion` } : {}

/** The app's window alone, also where another screen lies over it. */
function windowPicture(app) {
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Drawing
    Add-Type -Namespace Trial -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr into, uint flags); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Box box); public struct Box { public int Left, Top, Right, Bottom; }'
    $window = (Get-Process -Id $env:APP).MainWindowHandle
    if ($window -eq 0) { throw 'the app has no window' }
    $box = New-Object Trial.Win+Box
    $null = [Trial.Win]::GetWindowRect($window, [ref]$box)
    $bitmap = New-Object System.Drawing.Bitmap ($box.Right - $box.Left), ($box.Bottom - $box.Top)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $into = $graphics.GetHdc()
    $null = [Trial.Win]::PrintWindow($window, $into, 2)
    $graphics.ReleaseHdc($into)
    $bitmap.Save($env:PICTURE)`
  const env = { ...process.env, APP: String(app.pid), PICTURE: resolve('pictures', `${name}-window.png`) }
  execFileSync('powershell', ['-NoProfile', '-Command', script], { timeout: 60_000, env })
}

function open(more = {}) {
  const app = spawn(resolve(program), { stdio: 'inherit', detached: !isWindows, env: { ...process.env, USERPROFILE: home, ...DEBUG, ...more } })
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

if (isWindows && !app.ended) {
  try { windowPicture(app) } catch (error) { console.log(`No window picture: ${error.message}`) }
  try { await pages(PORT, resolve('pictures', name)) } catch (error) { console.log(`No screen pictures: ${error.message}`) }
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
