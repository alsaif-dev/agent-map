// node .github/trial/features.mjs <installed program>: what can be proved of the app's buttons with nobody
// to press them, by the flags that run the same code. Needs `claude` on PATH, with no sign-in, and
// CLAUDE_CONFIG_DIR set to a folder of its own.
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const program = resolve(process.argv[2])
const isWindows = process.platform === 'win32'
if (!process.env.CLAUDE_CONFIG_DIR) throw new Error('CLAUDE_CONFIG_DIR is not set')
const wait = ms => new Promise(done => setTimeout(done, ms))
const failures = []
const expect = (is, what) => {
  console.log(`${is ? 'ok' : 'FAILED'}: ${what}`)
  if (!is) failures.push(what)
}

const run = flag => {
  const { status, stdout, stderr, error } = spawnSync(program, [flag], { encoding: 'utf8', timeout: 300_000 })
  console.log(`${flag}: ${status ?? error?.message} ${stdout ?? ''}${stderr ?? ''}`)
  return status === 0
}
const listed = () =>
  JSON.parse(execSync('claude plugin list --json', { encoding: 'utf8', timeout: 120_000 }))
    .find(one => one.id === 'session-panel@agent-map' && one.scope === 'user')

expect(!listed(), 'the plugin is not there before')
expect(run('--connect'), 'connect ends well')
expect(listed()?.enabled === true, 'claude lists the plugin, turned on')
console.log(execSync('claude plugin marketplace list', { encoding: 'utf8', timeout: 120_000 }))
expect(run('--disconnect'), 'disconnect ends well')
expect(!listed(), 'claude lists the plugin no more')

/** What the system reads at sign-in, or nothing. */
function entry() {
  if (isWindows) {
    // An administrator's, as GitHub's runners are, goes to the machine's list; anyone else's to their own.
    const found = ['HKLM', 'HKCU']
      .map(hive => spawnSync('reg', ['query', `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`, '/v', 'Agent Map'], { encoding: 'utf8', timeout: 30_000 }))
      .filter(query => query.status === 0)
    return found.length ? found.map(query => query.stdout).join('') : null
  }
  const file =
    process.platform === 'darwin'
      ? join(homedir(), 'Library/LaunchAgents/Agent Map.plist')
      : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'autostart/Agent Map.desktop')
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

// What has to be started: the AppImage itself, not the program inside it.
const started = process.platform === 'darwin' ? 'Contents/MacOS/agent-map' : program.split(/[\\/]/).at(-1)
run('--autostart-on')
const on = entry()
console.log(on)
expect(on?.includes(started), 'start at sign-in on: an entry that starts this program')
run('--autostart-off')
expect(entry() === null, 'start at sign-in off: no entry')

const open = () => {
  const app = spawn(program, { stdio: 'inherit', detached: !isWindows })
  app.ended = false
  app.on('exit', () => (app.ended = true))
  return app
}
const first = open()
await wait(10_000)
const second = open()
await wait(20_000)
expect(!first.ended, 'the first app stays open')
expect(second.ended, 'a second start ends by itself')
// Its flags are done by the app that is open, not dropped.
run('--autostart-on')
await wait(3_000)
expect(entry()?.includes(started), 'with the app open, --autostart-on still makes the entry')
run('--autostart-off')
await wait(3_000)
expect(entry() === null, 'with the app open, --autostart-off still takes it away')
for (const app of [first, second]) {
  if (app.ended) continue
  if (isWindows) execFileSync('taskkill', ['/T', '/F', '/PID', String(app.pid)], { timeout: 30_000 })
  else process.kill(-app.pid, 'SIGKILL')
}

if (failures.length) console.log(`Failed: ${failures.join('; ')}`)
process.exit(failures.length ? 1 : 0)
