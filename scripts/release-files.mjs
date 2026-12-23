// The files of a release: named, gathered and listed in latest.json. None of this needs the signing key.
// scripts/release.mjs does a release; GitHub's builds name their own files with:
//   node scripts/release-files.mjs stage <platform> <bundle folder> <out folder> <commit> [version]
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * latest.json's platforms: what the updater downloads for each, what is there besides for a first install,
 * and the folder of a Tauri bundle each is made in.
 */
export const PLATFORMS = {
  'windows-x86_64': { updater: ['nsis', 'x64-setup.exe'] },
  'windows-aarch64': { updater: ['nsis', 'arm64-setup.exe'] },
  'darwin-aarch64': { updater: ['macos', 'aarch64.app.tar.gz'], also: ['dmg', 'aarch64.dmg'] },
  'darwin-x86_64': { updater: ['macos', 'x64.app.tar.gz'], also: ['dmg', 'x64.dmg'] },
  'linux-x86_64': { updater: ['appimage', 'amd64.AppImage'] },
}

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
 * Looks at what GitHub built (a folder for each download). Throws, naming all that is wrong, where a
 * platform is missing or was made from another commit or version. Gives each file of the release, where it
 * is and its SHA-256, to compare with from then on: the folders can be written to, by a test as well.
 */
export function gather(downloads, commit, app = config()) {
  const stamped = new Map()
  for (const entry of readdirSync(downloads, { withFileTypes: true })) {
    const stamp = join(downloads, entry.name, 'release.json')
    if (entry.isDirectory() && existsSync(stamp)) {
      const told = JSON.parse(readFileSync(stamp, 'utf8'))
      stamped.set(told.platform, { ...told, folder: join(downloads, entry.name) })
    }
  }
  const wrong = []
  const checked = new Map()
  for (const platform of Object.keys(PLATFORMS)) {
    const one = stamped.get(platform)
    if (!one) {
      wrong.push(`${platform}: not built on GitHub`)
      continue
    }
    if (one.commit !== commit) wrong.push(`${platform}: built from commit ${one.commit}, not ${commit}`)
    if (one.version !== app.version) wrong.push(`${platform}: version ${one.version}, not ${app.version}`)
    for (const name of namesOf(platform, app)) {
      const file = join(one.folder, name)
      if (!existsSync(file)) wrong.push(`${platform}: ${name} is missing`)
      else if (!isInstaller(file)) wrong.push(`${platform}: ${name} is empty, cut off or no file of its kind`)
      else if (one.sha256?.[name] !== sha256(file)) wrong.push(`${platform}: ${name} is not the file GitHub built`)
      else checked.set(name, { file, sha256: one.sha256[name] })
    }
  }
  if (wrong.length) throw new Error(`The release is not whole:\n${wrong.join('\n')}`)
  return checked
}

/** Throws where a file of the release folder is not the one `gather` checked. */
export function unchanged(checked, release) {
  const wrong = [...checked].filter(([name, one]) => sha256(join(release, name)) !== one.sha256)
  if (wrong.length) throw new Error(wrong.map(([name]) => `${name} is not the file that was checked`).join('\n'))
}

/** Puts the checked files into the release folder. */
export function put(checked, release) {
  mkdirSync(release, { recursive: true })
  for (const [name, one] of checked) copyFileSync(one.file, join(release, name))
  unchanged(checked, release)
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
 * Whether `signature` is this key's own for these bytes, as the app's updater will ask: a minisign
 * signature of their BLAKE2b hash, and one more over it and the comment that names the version.
 */
export function isSigned(bytes, signature, pubkey) {
  try {
    const [, key] = lines(pubkey)
    const [, first, comment, whole] = lines(signature)
    const signed = Buffer.from(first, 'base64')
    if (signed.toString('latin1', 0, 2) !== 'ED') return false
    const x = Buffer.from(key, 'base64').subarray(10).toString('base64url')
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
    const own = signed.subarray(10)
    const noted = Buffer.concat([own, Buffer.from(comment.slice('trusted comment: '.length))])
    const hash = createHash('blake2b512').update(bytes).digest()
    return verify(null, hash, publicKey, own) && verify(null, noted, publicKey, Buffer.from(whole, 'base64'))
  } catch {
    return false
  }
}

/**
 * Writes latest.json from the release folder. Throws where a platform has no file or signature, or a
 * signature is another key's, another version's or not its file's: the app would refuse that update.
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
    else if (!lines(signature)[2]?.split('\t').includes(`version:${version}`)) {
      wrong.push(`${platform}: not signed as version ${version}`)
    } else if (!isSigned(readFileSync(join(release, name)), signature, plugins.updater.pubkey)) {
      wrong.push(`${platform}: the signature does not fit the file`)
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
  const [task, platform, bundle, out, commit, version] = process.argv.slice(2)
  try {
    if (task !== 'stage') throw new Error(`unknown task: ${task}`)
    stage(platform, bundle, out, commit, version ? { ...config(), version } : config())
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
