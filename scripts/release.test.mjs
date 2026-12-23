// node --test scripts/release.test.mjs
// The whole release with GitHub, git, the tests and the signing made up.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { namesOf, PLATFORMS } from './release-files.mjs'
import { askPassword, findProgram, keyPath, npx, release } from './release.mjs'
import { testKey } from './test-key.mjs'

const COMMIT = 'abc123'
const PASSWORD = 'correct horse/battery'
const key = testKey()
const app = {
  productName: 'Agent Map',
  version: '2.0.0',
  plugins: { updater: { pubkey: key.pubkey, endpoints: ['https://github.com/o/r/releases/latest/download/latest.json'] } },
}

/** What `gh run download` leaves: a folder for each artifact. */
function download(folder, { without } = {}) {
  for (const platform of Object.keys(PLATFORMS)) {
    if (platform === without) continue
    const into = join(folder, `release-${platform}`)
    mkdirSync(into, { recursive: true })
    const sha256 = {}
    for (const name of namesOf(platform, app)) {
      const bytes = Buffer.alloc(600_000)
      if (name.endsWith('.exe')) bytes.write('MZ')
      else if (name.endsWith('.tar.gz')) bytes.set([0x1f, 0x8b])
      else if (name.endsWith('.dmg')) bytes.write('koly', bytes.length - 512)
      else bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0x41, 0x49, 2])
      writeFileSync(join(into, name), bytes)
      sha256[name] = createHash('sha256').update(bytes).digest('hex')
    }
    writeFileSync(join(into, 'release.json'), JSON.stringify({ platform, commit: COMMIT, version: app.version, sha256 }))
  }
}

const done = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr })
const good = { databaseId: 7, headSha: COMMIT, status: 'completed', conclusion: 'success' }

/**
 * Runs a release where all goes well, but for what is told: `answers` takes the place of a command's
 * answer, by the words it begins with.
 */
async function run({ answers = {}, args, terminal = true, missing = [], password = PASSWORD, without, noKey } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-run-'))
  const home = join(root, 'home')
  const temp = join(root, 'temp')
  mkdirSync(join(home, '.tauri'), { recursive: true })
  mkdirSync(join(home, '.cargo/bin'), { recursive: true })
  mkdirSync(temp)
  writeFileSync(join(home, '.cargo/bin/cargo'), '')
  if (!noKey) writeFileSync(join(home, '.tauri/agent-map.key'), 'not read')
  const out = join(root, 'repo/src-tauri/target/release/bundle/release')
  // Left by an earlier release.
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'old'), '')
  const calls = []
  const said = []
  const passwords = [password].flat()
  const usual = {
    'git status': done(),
    'git rev-parse HEAD': done(`${COMMIT}\n`),
    'git rev-parse origin/main': done(`${COMMIT}\n`),
    'gh release view': done('{"tagName":"v1.0.3"}'),
    'gh run list': done(JSON.stringify([good])),
  }
  const tools = {
    root: join(root, 'repo'),
    home,
    temp,
    app,
    platform: 'linux',
    terminal,
    env: { PATH: '/bin', TAURI_SIGNING_PRIVATE_KEY: 'left', tauri_signing_private_key_password: 'left' },
    log: line => said.push(String(line)),
    which: name => (missing.includes(name) || name === 'cargo' ? undefined : name),
    askPassword: async () => (calls.push({ line: 'ask' }), passwords.length > 1 ? passwords.shift() : passwords[0]),
    run: async (command, args, options = {}) => {
      const line = [command === process.execPath ? 'node' : command, ...args].join(' ')
      calls.push({ line, args: [command, ...args], env: options.env })
      const answer = Object.entries({ ...usual, ...answers }).find(([start]) => line.startsWith(start))?.[1]
      if (typeof answer === 'function') return answer({ calls, args, options })
      if (answer) return answer
      if (line.startsWith('gh run download')) download(args.at(-1), { without })
      if (line.includes(' signer sign ')) writeFileSync(`${args.at(-1)}.sig`, key.signature(args.at(-1), app.version))
      return done()
    },
  }
  let error
  await release(args ?? [], tools).catch(caught => (error = caught))
  const left = existsSync(out) ? readdirSync(out) : []
  const downloads = readdirSync(temp)
  rmSync(root, { recursive: true })
  return { error, calls, said: said.join('\n'), left, downloads, home }
}

const signings = calls => calls.filter(one => one.line.includes(' signer sign '))
const asked = calls => calls.some(one => one.line === 'ask')

test('a good release signs every update file and writes latest.json, and says where to upload', async () => {
  const { error, calls, said, left, downloads, home } = await run()
  assert.ifError(error)
  assert.equal(signings(calls).length, 5)
  for (const one of signings(calls)) {
    assert.match(one.line, /^npx --yes @tauri-apps\/cli@2\.13\.1 signer sign --private-key-path /)
    assert.ok(one.line.includes(join(home, '.tauri/agent-map.key')))
    assert.ok(one.line.includes('--app-version 2.0.0'))
  }
  assert.ok(left.includes('latest.json'))
  assert.equal(left.filter(name => name.endsWith('.sig')).length, 5)
  assert.ok(!left.includes('old'))
  assert.deepEqual(downloads, [])
  assert.match(said, /releases\/new/)
  assert.match(said, /v2\.0\.0/)
})

test('the password goes to the signing alone, and only in its environment', async () => {
  const { calls, said } = await run()
  for (const one of calls.filter(one => one.args)) {
    assert.ok(!one.line.includes(PASSWORD), one.line)
    const isSigning = one.line.includes(' signer sign ')
    assert.equal(one.env?.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, isSigning ? PASSWORD : undefined, one.line)
    assert.equal(one.env?.tauri_signing_private_key_password, undefined, one.line)
    assert.equal(one.env?.TAURI_SIGNING_PRIVATE_KEY, undefined, one.line)
  }
  assert.ok(!said.includes(PASSWORD))
})

test('the CLI is fetched and the tests run before the password is asked for', async () => {
  const { calls } = await run()
  const at = find => calls.findIndex(one => one.line.includes(find))
  const ask = calls.findIndex(one => one.line === 'ask')
  for (const before of ['cli@2.13.1 --version', 'node --test', 'cargo test', 'claude plugin test mod']) {
    assert.ok(at(before) >= 0 && at(before) < ask, before)
  }
})

test('a signing that fails is told, without the password', async () => {
  const { error, said, left } = await run({
    answers: { 'npx --yes @tauri-apps/cli@2.13.1 signer sign': done(`out ${PASSWORD}`, 1, `wrong password ${PASSWORD}`) },
  })
  assert.match(error.message, /could not be signed/)
  assert.match(said, /wrong password \*\*\*/)
  assert.ok(!said.includes(PASSWORD) && !error.message.includes(PASSWORD))
  assert.ok(!left.includes('latest.json'))
})

test('each reason to stop, and nothing is signed', async () => {
  const fail = done('', 1, 'told by it')
  const twice = (first, then) => {
    let count = 0
    return () => (count++ ? then : first)
  }
  for (const [how, why] of [
    [{ noKey: true }, /no signing key/],
    [{ terminal: false }, /terminal/],
    [{ answers: { 'node scripts/check-versions.mjs': fail } }, /see the message above/],
    [{ missing: ['claude'] }, /claude was not found/],
    [{ missing: ['gh'] }, /gh \(GitHub CLI\) was not found/],
    [{ missing: ['git'] }, /git was not found/],
    [{ answers: { 'git status': done(' M file\n') } }, /not committed/],
    [{ answers: { 'git status': fail } }, /not committed/],
    [{ answers: { 'git fetch': fail } }, /could not be fetched/],
    [{ answers: { 'git rev-parse origin/main': done('other\n') } }, /Release the tip of main/],
    [{ answers: { 'gh release view': fail } }, /latest published release could not be read/],
    [{ answers: { 'gh release view': done('{"tagName":"v2.0.0"}') } }, /not newer than the published v2\.0\.0/],
    [{ answers: { 'gh run list': fail } }, /GitHub could not be asked/],
    [{ answers: { 'gh run list': done('[]') } }, /no good build of commit abc123/],
    [{ answers: { 'gh run list': done(JSON.stringify([{ ...good, headSha: 'other' }])) } }, /no good build/],
    [{ answers: { 'gh run list': done(JSON.stringify([{ ...good, conclusion: 'failure' }])) } }, /no good build/],
    [
      { answers: { 'gh run list': done(JSON.stringify([{ ...good, status: 'in_progress', conclusion: '' }])), 'gh run watch': fail } },
      /GitHub's build failed/,
    ],
    [{ answers: { 'gh run download': fail } }, /could not be downloaded/],
    [{ without: 'windows-x86_64' }, /windows-x86_64: not built on GitHub/],
    [{ answers: { 'node --test': fail } }, /node tests/],
    [{ answers: { 'claude plugin': fail, 'node --test': fail } }, /node tests, mod tests/],
    [{ answers: { 'npx --yes @tauri-apps/cli@2.13.1 --version': fail } }, /signing program could not be fetched/],
    [{ answers: { 'git status': twice(done(), done(' M file\n')) } }, /no longer commit abc123/],
    [{ answers: { 'git rev-parse HEAD': twice(done(`${COMMIT}\n`), done('other\n')) } }, /no longer commit abc123/],
    [{ password: null }, /cancelled/],
  ]) {
    const { error, calls, left, downloads } = await run(how)
    assert.match(error?.message ?? 'no stop', why)
    assert.equal(signings(calls).length, 0, String(why))
    assert.ok(!left.includes('latest.json'))
    assert.deepEqual(downloads, [], String(why))
    if (!String(why).match(/no longer|cancelled/)) assert.ok(!asked(calls), String(why))
  }
})

test('a build still under way is waited for', async () => {
  const running = { ...good, status: 'in_progress', conclusion: '' }
  const { error, calls } = await run({ answers: { 'gh run list': done(JSON.stringify([running])) } })
  assert.ifError(error)
  assert.ok(calls.some(one => one.line === 'gh run watch 7 --exit-status --interval 30'))
})

test('cargo is taken from ~/.cargo/bin where PATH has none', async () => {
  const { calls, home } = await run()
  assert.ok(calls.some(one => one.line.startsWith(`${join(home, '.cargo/bin/cargo')} test --locked`)))
})

test('the key is the one told, else the usual one', () => {
  assert.equal(keyPath([], '/home/a'), join('/home/a', '.tauri', 'agent-map.key'))
  assert.equal(keyPath(['--key', 'k/my.key'], '/home/a'), resolve('k/my.key'))
  assert.throws(() => keyPath(['--key'], '/home/a'), /--key/)
  assert.throws(() => keyPath(['--password', 'x'], '/home/a'), /--password/)
})

test('npx is run without a shell, on Windows through node', () => {
  assert.deepEqual(npx('linux', '/usr/bin/node'), ['npx', []])
  const [command, [script]] = npx('win32', process.execPath, () => true)
  assert.equal(command, process.execPath)
  assert.match(script, /npx-cli\.js$/)
  assert.throws(() => npx('win32', process.execPath, () => false), /npx/)
})

test('a program is looked for along PATH', () => {
  const there = file => file === join('/b', 'gh')
  assert.equal(findProgram('gh', { PATH: '/a:/b' }, 'linux', there), join('/b', 'gh'))
  assert.equal(findProgram('cargo', { PATH: '/a:/b' }, 'linux', there), undefined)
})

/** The folder `gh run download` was given. */
const downloadedTo = calls => calls.find(one => one.line.startsWith('gh run download')).args.at(-1)

/** Other bytes of the same kind, with a release.json that tells of them. */
function swap(folder) {
  const into = join(folder, 'release-linux-x86_64')
  const [name] = namesOf('linux-x86_64', app)
  const bytes = readFileSync(join(into, name))
  bytes[1000] = 1
  writeFileSync(join(into, name), bytes)
  const told = JSON.parse(readFileSync(join(into, 'release.json'), 'utf8'))
  told.sha256[name] = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(join(into, 'release.json'), JSON.stringify(told))
}

test('a download changed while the tests ran is not signed, whatever its release.json says by then', async () => {
  const answers = { 'node --test': ({ calls }) => (swap(downloadedTo(calls)), done()) }
  const { error, calls, left } = await run({ answers })
  assert.match(error?.message ?? 'no stop', /amd64\.AppImage is not the file that was checked/)
  assert.equal(signings(calls).length, 0)
  assert.ok(!left.includes('latest.json'))
})

test('a file changed in the release folder while signing stops it before latest.json', async () => {
  const answers = {
    'npx --yes @tauri-apps/cli@2.13.1 signer sign': ({ args }) => {
      const file = args.at(-1)
      if (file.endsWith('.AppImage')) writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('x')]))
      writeFileSync(`${file}.sig`, key.signature(file, app.version))
      return done()
    },
  }
  const { error, left } = await run({ answers })
  assert.match(error?.message ?? 'no stop', /not the file that was checked/)
  assert.ok(!left.includes('latest.json'))
})

test('an empty password is asked for again, and nothing is signed with it', async () => {
  const { error, calls, said } = await run({ password: ['', '', PASSWORD] })
  assert.ifError(error)
  assert.equal(calls.filter(one => one.line === 'ask').length, 3)
  assert.match(said, /password was empty/)
  for (const one of signings(calls)) assert.equal(one.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, PASSWORD)
})

test('closing the terminal also removes what was downloaded, for as long as there is any', async () => {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const counts = () => signals.map(one => process.listenerCount(one))
  const before = counts()
  let during
  const { error } = await run({ answers: { 'node --test': () => ((during = counts()), done()) } })
  assert.ifError(error)
  assert.deepEqual(during, before.map(count => count + 1))
  assert.deepEqual(counts(), before)
})

/** A terminal that types `early` before the prompt is there, and `keys` after it. */
async function typed(keys, early = []) {
  const input = Object.assign(new EventEmitter(), { modes: [], resume() {}, pause() {}, setEncoding() {} })
  input.setRawMode = raw => input.modes.push(raw)
  const shown = []
  let prompted
  const prompt = new Promise(done => (prompted = done))
  const answer = askPassword(input, { write: text => (shown.push(text), prompted()) }, 20)
  for (const one of early) input.emit('data', one)
  await prompt
  for (const one of keys) input.emit('data', one)
  return { answer, input, shown: () => shown.join('') }
}

test('the password is not shown, and the terminal is as before afterwards', async () => {
  const { answer, input, shown } = await typed(['ab', 'x\x7f', '\x1b[A', 'c d\r'])
  assert.equal(await answer, 'abc d')
  assert.deepEqual(input.modes, [true, false])
  assert.equal(shown(), 'Password of the signing key: \n')
  assert.equal(input.listenerCount('data'), 0)
})

test('what was typed before the prompt appeared is thrown away', async () => {
  const { answer } = await typed(['secret\r'], ['\r', 'stray'])
  assert.equal(await answer, 'secret')
})

test('Ctrl+C at the password gives none and restores the terminal, also before the prompt', async () => {
  for (const [keys, early] of [[['ab', '\x03'], []], [[], ['\x03']]]) {
    const { answer, input } = await typed(keys, early)
    assert.equal(await answer, null)
    assert.deepEqual(input.modes, [true, false])
  }
})
