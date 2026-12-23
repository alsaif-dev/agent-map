// Makes a release, ready to upload: every system's installer and one latest.json. Publishes nothing.
// GitHub builds them all from this commit, without the key, so the commit has to be pushed to main first.
// The update files are signed here, after the tests: a test or a build runs other people's code, which gets
// neither the key nor its password.
//   node scripts/release.mjs [--key <path to agent-map.key>]
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, gather, isNewer, latest, put, unchanged, updaters } from './release-files.mjs'

const TAURI = ['--yes', '@tauri-apps/cli@2.13.1']
const PASSWORD = 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'

/** A reason to stop, told as it is. */
class Stop extends Error {}
const stop = why => {
  throw new Stop(why)
}

/** Where the signing key is. It is only passed on: nothing here reads it. */
export function keyPath(args, home = homedir()) {
  if (!args.length) return join(home, '.tauri', 'agent-map.key')
  const [flag, path, ...more] = args
  if (flag !== '--key' || !path || more.length) stop(`only --key <path> is understood, not: ${args.join(' ')}`)
  return resolve(path)
}

export function findProgram(name, env, platform, exists = existsSync) {
  const ends = platform === 'win32' ? ['.exe', '.cmd'] : ['']
  const path = env.PATH ?? env.Path ?? ''
  // Windows parts its PATH with ';' and the others with ':'.
  const folders = path.split(platform === 'win32' ? ';' : ':').filter(Boolean)
  return folders.flatMap(folder => ends.map(end => join(folder, name + end))).find(file => exists(file))
}

/** npx on Windows is a .cmd, which starts only through a shell; node runs the script behind it instead. */
export function npx(platform, node = process.execPath, exists = existsSync) {
  if (platform !== 'win32') return ['npx', []]
  const script = join(dirname(node), 'node_modules/npm/bin/npx-cli.js')
  if (!exists(script)) stop(`npx was not found at ${script}. Nothing was signed.`)
  return [node, [script]]
}

/**
 * Asked for where nothing shows it, and never an argument. Null where the asking was given up. What was
 * typed before, such as an Enter while the tests ran, waits in the terminal: it is read for `settle`
 * milliseconds and thrown away, and only then comes the prompt.
 */
export function askPassword(input = process.stdin, output = process.stderr, settle = 200) {
  return new Promise(done => {
    let typed = ''
    let isAsking = false
    const finish = answer => {
      clearTimeout(prompt)
      input.removeListener('data', take)
      input.setRawMode(false)
      input.pause()
      output.write('\n')
      done(answer)
    }
    const take = data => {
      // Ctrl+C counts also before the prompt.
      if (!isAsking) return String(data).includes('\x03') && finish(null)
      // Arrows and other keys that send a sequence are no part of a password.
      for (const key of String(data).replace(/\x1b(\[[0-9;]*[~A-Za-z]|O.)?/g, '')) {
        if (key === '\r' || key === '\n') return finish(typed)
        // Ctrl+C and Ctrl+D: in raw mode they end nothing by themselves.
        if (key === '\x03' || key === '\x04') return finish(null)
        if (key === '\x7f' || key === '\b') typed = [...typed].slice(0, -1).join('')
        else if (key === '\x15') typed = ''
        else if (key >= ' ') typed += key
      }
    }
    input.setEncoding('utf8')
    input.setRawMode(true)
    input.on('data', take)
    input.resume()
    const prompt = setTimeout(() => {
      isAsking = true
      output.write('Password of the signing key: ')
    }, settle)
  })
}

/** A command's end: its code and, unless it writes to the screen itself, what it said. */
export function runProgram(command, args, { cwd, env, show } = {}) {
  return new Promise(done => {
    // An npm install of claude on Windows is a .cmd. Its arguments are fixed words.
    const isScript = /\.cmd$/i.test(command)
    const options = { cwd, env, stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'] }
    const child = isScript ? spawn(`"${command}" ${args.join(' ')}`, { ...options, shell: true }) : spawn(command, args, options)
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8').on('data', text => (stdout += text))
    child.stderr?.setEncoding('utf8').on('data', text => (stderr += text))
    child.on('error', error => done({ code: 1, stdout, stderr: `${stderr}${error.message}\n` }))
    child.on('close', code => done({ code: code ?? 1, stdout, stderr }))
  })
}

/** The GitHub run of exactly this commit to take: a good one, else one still under way. */
export function pickRun(runs, commit) {
  const own = runs.filter(one => one?.headSha === commit)
  return own.find(one => one.conclusion === 'success') ?? own.find(one => one.status !== 'completed')
}

export async function release(args, tools) {
  const { root, home, platform, log, app } = tools
  const key = keyPath(args, home)
  if (!existsSync(key)) stop(`there is no signing key at ${key}`)
  if (!tools.terminal) stop('run this in a terminal: the password of the key is asked for there.')
  // Nothing left in this shell reaches the tests or the signing program.
  const env = Object.fromEntries(Object.entries(tools.env).filter(([name]) => !name.toUpperCase().startsWith('TAURI_SIGNING_PRIVATE_KEY')))
  const run = (command, args, more) => tools.run(command, args, { cwd: root, env, ...more })
  /** What a command says; where it fails, what it told and then why that stops the release. */
  const ask = async (command, args, why) => {
    const { code, stdout, stderr } = await run(command, args)
    if (code !== 0) {
      log(`${stdout}${stderr}`.trim())
      stop(why)
    }
    return stdout.trim()
  }

  const versions = await run(process.execPath, ['scripts/check-versions.mjs'], { show: true })
  if (versions.code !== 0) stop('see the message above. Nothing was signed.')
  const inUserFolder = join(home, '.cargo/bin', platform === 'win32' ? 'cargo.exe' : 'cargo')
  const cargo = tools.which('cargo') ?? (existsSync(inUserFolder) ? inUserFolder : stop('cargo was not found. Nothing was signed.'))
  const claude = tools.which('claude') ?? stop('claude was not found, so the mod cannot be tested. Nothing was signed.')
  const gh = tools.which('gh') ?? stop('gh (GitHub CLI) was not found. Nothing was signed.')
  const git = tools.which('git') ?? stop('git was not found. Nothing was signed.')

  // What is tested and tagged here has to be what GitHub built.
  const changed = await run(git, ['status', '--porcelain'])
  if (changed.code !== 0 || changed.stdout.trim()) stop('there are changes that are not committed. Nothing was signed.')
  const commit = await ask(git, ['rev-parse', 'HEAD'], 'the commit could not be read. Nothing was signed.')
  await ask(git, ['fetch', '--quiet', 'origin', 'main'], 'origin/main could not be fetched. Nothing was signed.')
  // The tip and nothing older: a release is what main is.
  const tip = await ask(git, ['rev-parse', 'origin/main'], 'origin/main could not be read. Nothing was signed.')
  if (tip !== commit) {
    stop(`this folder is at commit ${commit}, and origin/main is at ${tip}. Release the tip of main: push or pull first. Nothing was signed.`)
  }

  const published = await ask(gh, ['release', 'view', '--json', 'tagName'], 'the latest published release could not be read (see above). Nothing was signed.')
  const { tagName } = JSON.parse(published)
  if (!isNewer(app.version, tagName)) {
    stop(`version ${app.version} is not newer than the published ${tagName}. Raise the version. Nothing was signed.`)
  }
  const listed = await ask(
    gh,
    ['run', 'list', '--workflow', 'bundles.yml', '--branch', 'main', '--commit', commit, '--limit', '20', '--json', 'databaseId,headSha,status,conclusion'],
    'GitHub could not be asked (see above). Nothing was signed.',
  )
  const built = pickRun(JSON.parse(listed), commit)
  if (!built) {
    stop(`GitHub has no good build of commit ${commit}. Push it to main, or rerun its failed Bundles run, then run this again. Nothing was signed.`)
  }
  if (built.conclusion !== 'success') {
    log('Waiting for GitHub to finish building...')
    const watched = await run(gh, ['run', 'watch', String(built.databaseId), '--exit-status', '--interval', '30'], { show: true })
    if (watched.code !== 0) stop("GitHub's build failed. Nothing was signed.")
  }

  const downloads = mkdtempSync(join(tools.temp, 'agent-map-release-'))
  const remove = () => rmSync(downloads, { recursive: true, force: true })
  // Also where the script is stopped with Ctrl+C, which passes `finally` by.
  const interrupted = () => {
    remove()
    process.exit(130)
  }
  // SIGHUP: the terminal was closed.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.once(signal, interrupted)
  try {
    log('Fetching what GitHub built...')
    const fetched = await run(gh, ['run', 'download', String(built.databaseId), '--dir', downloads], { show: true })
    if (fetched.code !== 0) stop('the builds could not be downloaded. Nothing was signed.')
    // Before the tests, which take long. What they could change afterwards is compared with this.
    const checked = gather(downloads, commit, app)

    log('Running the tests...')
    // Side by side, each shown where it fails.
    const suites = [
      ['node tests', process.execPath, ['--test', 'ui/*.test.js', 'scripts/*.test.mjs']],
      ['cargo test', cargo, ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml']],
      ['mod tests', claude, ['plugin', 'test', 'mod']],
    ]
    const results = await Promise.all(suites.map(async ([name, command, args]) => ({ name, ...(await run(command, args)) })))
    const failed = results.filter(one => one.code !== 0)
    for (const one of failed) log(`${one.stdout}${one.stderr}`)
    if (failed.length) stop(`${failed.map(one => one.name).join(', ')}. Nothing was signed.`)

    const out = join(root, 'src-tauri/target/release/bundle/release')
    // So that nothing of an earlier release is taken for this one's.
    rmSync(out, { recursive: true, force: true })
    // Fetched before there is a password that a download could be given.
    const [node, first] = npx(platform)
    await ask(node, [...first, ...TAURI, '--version'], 'the signing program could not be fetched (see above). Nothing was signed.')

    let password = await tools.askPassword()
    while (password === '') {
      log('The password was empty. Type it again, or Ctrl+C to give up.')
      password = await tools.askPassword()
    }
    if (password === null) stop('cancelled. Nothing was signed.')
    // The tests and the typing take long enough for the folder to have changed.
    const head = await run(git, ['rev-parse', 'HEAD'])
    const now = await run(git, ['status', '--porcelain'])
    if (head.code !== 0 || now.code !== 0 || head.stdout.trim() !== commit || now.stdout.trim()) {
      stop(`the folder is no longer commit ${commit} as GitHub built it. Nothing was signed.`)
    }
    put(checked, out)
    for (const name of updaters(app)) {
      log(`Signing ${name}`)
      const signed = await run(node, [...first, ...TAURI, 'signer', 'sign', '--private-key-path', key, '--app-version', app.version, join(out, name)], {
        // For the signing alone.
        env: { ...env, [PASSWORD]: password },
      })
      if (signed.code !== 0) {
        const told = `${signed.stdout}${signed.stderr}`.trim()
        log(told.replaceAll(password, '***'))
        stop(`${name} could not be signed (see above). Upload nothing.`)
      }
    }
    // What was signed is still what was checked, and each signature is checked against the app's public key.
    unchanged(checked, out)
    latest(out, undefined, app)
    const page = app.plugins.updater.endpoints[0].replace('/latest/download/latest.json', '/new')
    log(`DONE. On ${page}, publish a release tagged v${app.version} (commit ${commit}), not a pre-release, with every file in ${out}`)
  } finally {
    for (const signal of signals) process.removeListener(signal, interrupted)
    remove()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env
  release(process.argv.slice(2), {
    root: fileURLToPath(new URL('..', import.meta.url)),
    home: homedir(),
    temp: tmpdir(),
    app: config(),
    platform: process.platform,
    terminal: Boolean(process.stdin.isTTY),
    env,
    log: line => console.log(line),
    which: name => findProgram(name, env, process.platform),
    askPassword: () => askPassword(),
    run: runProgram,
  }).catch(error => {
    console.error(`FAILED: ${error.message}`)
    process.exitCode = 1
  })
}
