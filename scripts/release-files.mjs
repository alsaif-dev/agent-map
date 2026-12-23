// The files of a release: named, gathered and listed in latest.json. None of this needs the signing key.
//   node scripts/release-files.mjs stage <platform> <bundle folder> <out folder> <commit> [version]
//   node scripts/release-files.mjs check <downloads> <commit>     GitHub's alone, before the long build
//   node scripts/release-files.mjs gather <downloads> <built nsis folder> <release folder> <commit>
//   node scripts/release-files.mjs newer <published tag>    fails where this version is not newer
//   node scripts/release-files.mjs updaters            the files of a release folder that are to be signed
//   node scripts/release-files.mjs latest <release folder> [address the files are at]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * latest.json's platforms: what the updater downloads for each, what is there besides for a first install,
 * and the folder of a Tauri bundle each is made in. Windows x64 is built where the key is.
 */
export const PLATFORMS = {
  'windows-x86_64': { updater: ['nsis', 'x64-setup.exe'] },
  'windows-aarch64': { updater: ['nsis', 'arm64-setup.exe'] },
  'darwin-aarch64': { updater: ['macos', 'aarch64.app.tar.gz'], also: ['dmg', 'aarch64.dmg'] },
  'darwin-x86_64': { updater: ['macos', 'x64.app.tar.gz'], also: ['dmg', 'x64.dmg'] },
  'linux-x86_64': { updater: ['appimage', 'amd64.AppImage'] },
}

const LOCAL = 'windows-x86_64'
const root = fileURLToPath(new URL('..', import.meta.url))
export const config = () => JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))

export function namesOf(platform, { productName, version }) {
  const { updater, also } = PLATFORMS[platform]
  const name = ([, end]) => `${productName}_${version}_${end}`
  return [updater, also].filter(Boolean).map(name)
}

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

/** Below any installer's size: an empty or cut-off file is not signed. */
const SMALLEST = 500_000

/** Whether a file of this name is what its name says, by the bytes its kind of file has. */
const KINDS = {
  '.exe': bytes => bytes.toString('latin1', 0, 2) === 'MZ',
  '.tar.gz': bytes => bytes[0] === 0x1f && bytes[1] === 0x8b,
  '.AppImage': bytes => bytes.toString('latin1', 0, 4) === '\x7fELF' && bytes.toString('latin1', 8, 10) === 'AI',
  // A disk image ends with a 512-byte trailer.
  '.dmg': bytes => bytes.toString('latin1', bytes.length - 512, bytes.length - 508) === 'koly',
}

function isInstaller(file) {
  const bytes = readFileSync(file)
  const [, is] = Object.entries(KINDS).find(([end]) => file.endsWith(end))
  return bytes.length >= SMALLEST && is(bytes)
}

/** Puts one platform's files, under their release names, with the commit they were made from. */
export function stage(platform, bundle, out, commit, app = config()) {
  const { updater, also } = PLATFORMS[platform]
  const [packed, image] = namesOf(platform, app)
  mkdirSync(out, { recursive: true })
  if (updater[0] === 'macos') {
    // Tauri makes this only where it has the key: the app's folder, packed, as its updater takes it.
    execFileSync('tar', ['-czf', join(out, packed), '-C', join(bundle, 'macos'), `${app.productName}.app`], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
  } else copyFileSync(join(bundle, updater[0], packed), join(out, packed))
  if (also) copyFileSync(join(bundle, also[0], image), join(out, image))
  const told = Object.fromEntries(namesOf(platform, app).map(name => [name, sha256(join(out, name))]))
  writeFileSync(join(out, 'release.json'), `${JSON.stringify({ platform, commit, version: app.version, sha256: told })}\n`)
}

/**
 * Brings together what GitHub built (a folder for each download) and what was built here. Throws, naming
 * all that is wrong, where a platform is missing or was made from another commit or version. With no
 * folder of what was built here, only GitHub's are looked at, and nothing is copied.
 */
export function gather(downloads, built, release, commit, app = config()) {
  const stamped = new Map()
  for (const entry of readdirSync(downloads, { withFileTypes: true })) {
    const stamp = join(downloads, entry.name, 'release.json')
    if (entry.isDirectory() && existsSync(stamp)) {
      const told = JSON.parse(readFileSync(stamp, 'utf8'))
      stamped.set(told.platform, { ...told, folder: join(downloads, entry.name) })
    }
  }
  const wrong = []
  const copies = []
  for (const platform of Object.keys(PLATFORMS)) {
    if (platform === LOCAL && !built) continue
    let folder = built
    let told
    if (platform !== LOCAL) {
      const one = stamped.get(platform)
      if (!one) {
        wrong.push(`${platform}: not built on GitHub`)
        continue
      }
      if (one.commit !== commit) wrong.push(`${platform}: built from commit ${one.commit}, not ${commit}`)
      if (one.version !== app.version) wrong.push(`${platform}: version ${one.version}, not ${app.version}`)
      folder = one.folder
      told = one.sha256 ?? {}
    }
    for (const name of namesOf(platform, app)) {
      const file = join(folder, name)
      if (!existsSync(file)) wrong.push(`${platform}: ${name} is missing`)
      else if (!isInstaller(file)) wrong.push(`${platform}: ${name} is empty, cut off or no file of its kind`)
      else if (told && told[name] !== sha256(file)) wrong.push(`${platform}: ${name} is not the file GitHub built`)
      else copies.push([file, name])
    }
  }
  if (wrong.length) throw new Error(`The release is not whole:\n${wrong.join('\n')}`)
  if (!built) return
  mkdirSync(release, { recursive: true })
  for (const [from, name] of copies) copyFileSync(from, join(release, name))
}

export const updaters = (app = config()) => Object.keys(PLATFORMS).map(platform => namesOf(platform, app)[0])

/** Whether `version` is above that of the published release's tag, number by number. */
export function isNewer(version, tag) {
  const numbers = text => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number)
  const [mine, theirs] = [numbers(version), numbers(tag)]
  if (!mine || !theirs) throw new Error(`Cannot compare versions ${version} and ${tag}`)
  const first = mine.findIndex((number, i) => number !== theirs[i])
  return first >= 0 && mine[first] > theirs[first]
}

/** A minisign text as Tauri hands it around, in base64: its lines. */
const lines = text => Buffer.from(text, 'base64').toString('utf8').split(/\r?\n/)
/** The id of the key it belongs to: the eight bytes after the algorithm's two. */
const keyOf = text => Buffer.from(lines(text)[1] ?? '', 'base64').subarray(2, 10).toString('hex')

/**
 * Writes latest.json from the release folder. Throws where a platform has no file or signature, or a
 * signature is another key's or another version's: the app would refuse that update.
 */
export function latest(release, address, app = config(), platforms = Object.keys(PLATFORMS)) {
  const { version, plugins } = app
  // The release is tagged v<version>.
  const at = address ?? `${plugins.updater.endpoints[0].replace('/latest/download/latest.json', '/download')}/v${version}`
  const wrong = []
  const told = {}
  for (const platform of platforms) {
    const [name] = namesOf(platform, app)
    const signed = join(release, `${name}.sig`)
    if (!existsSync(join(release, name)) || !existsSync(signed)) {
      wrong.push(`${platform}: ${name} or its .sig is missing`)
      continue
    }
    const signature = readFileSync(signed, 'utf8').trim()
    if (keyOf(signature) !== keyOf(plugins.updater.pubkey)) wrong.push(`${platform}: signed with another key`)
    if (!lines(signature)[2]?.split('\t').includes(`version:${version}`)) {
      wrong.push(`${platform}: not signed as version ${version}`)
    }
    // GitHub turns the spaces of an uploaded file's name into dots.
    told[platform] = { signature, url: `${at}/${name.replaceAll(' ', '.')}` }
  }
  if (wrong.length) throw new Error(`No latest.json:\n${wrong.join('\n')}`)
  const all = { version, pub_date: new Date().toISOString(), platforms: told }
  writeFileSync(join(release, 'latest.json'), `${JSON.stringify(all, null, 2)}\n`)
  return all
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [task, ...args] = process.argv.slice(2)
  try {
    if (task === 'stage') {
      const [platform, bundle, out, commit, version] = args
      stage(platform, bundle, out, commit, version ? { ...config(), version } : config())
    } else if (task === 'check') gather(args[0], null, null, args[1])
    else if (task === 'gather') gather(...args)
    else if (task === 'newer') {
      if (!isNewer(config().version, args[0])) throw new Error(`Version ${config().version} is not newer than the published ${args[0]}`)
    } else if (task === 'updaters') console.log(updaters().join('\n'))
    else if (task === 'latest') console.log(Object.values(latest(args[0], args[1]).platforms).map(one => one.url).join('\n'))
    else throw new Error(`unknown task: ${task}`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
