// Opens the built app with made-up sessions and takes pictures of the screen.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'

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

const isLinux = process.platform === 'linux'
const desktop = isLinux && spawn('openbox', { stdio: 'inherit' })
const app = spawn('src-tauri/target/release/agent-map', { stdio: 'inherit', env: { ...process.env, USERPROFILE: home } })
let ended = null
app.on('error', error => (ended = String(error)))
app.on('exit', (code, signal) => (ended = `exit ${code ?? signal}`))

/** What windows there are, for when the picture is empty. */
const windows = () =>
  console.log(isLinux
    ? execFileSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8' })
    : execFileSync('ps', ['-axo', 'pid,pcpu,state,comm'], { encoding: 'utf8' }).split('\n').filter(line => /agent-map|WebKit/.test(line)).join('\n'))

const wait = ms => new Promise(done => setTimeout(done, ms))
const picture = name =>
  process.platform === 'darwin'
    ? execFileSync('screencapture', ['-x', `pictures/${name}.png`])
    : execFileSync('import', ['-window', 'root', `pictures/${name}.png`])
for (const name of ['first', 'later']) {
  await wait(10_000)
  try { windows(); picture(name) } catch (error) { console.log(`No picture: ${error.message}`) }
}
clearInterval(writing)
console.log(ended ? `The app ended by itself: ${ended}` : 'The app was still open after 20 seconds.')
app.kill()
if (desktop) desktop.kill()
process.exit(ended ? 1 : 0)
