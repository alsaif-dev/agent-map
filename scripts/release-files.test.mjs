// node --test scripts/release-files.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { testKey } from './test-key.mjs'
import { gather, isNewer, latest, namesOf, PLATFORMS, put, stage, updaters } from './release-files.mjs'

const key = testKey()
const app = {
  productName: 'Agent Map',
  version: '2.0.0',
  plugins: {
    updater: {
      pubkey: key.pubkey,
      endpoints: ['https://github.com/o/r/releases/latest/download/latest.json'],
    },
  },
}

/** Large enough for an installer, and starting or ending as its kind of file does. */
function installer(name) {
  const bytes = Buffer.alloc(600_000)
  if (name.endsWith('.exe')) bytes.write('MZ')
  else if (name.endsWith('.tar.gz')) bytes.set([0x1f, 0x8b])
  else if (name.endsWith('.dmg')) bytes.write('koly', bytes.length - 512)
  else bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0x41, 0x49, 2])
  return bytes
}

/** What GitHub's downloads leave. */
function made({ without, commit = 'abc', version = app.version } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-'))
  const [downloads, release] = ['downloads', 'release'].map(name => join(root, name))
  mkdirSync(downloads)
  for (const platform of Object.keys(PLATFORMS)) {
    if (platform === without) continue
    const folder = join(downloads, `release-${platform}`)
    mkdirSync(folder)
    const sha256 = {}
    for (const name of namesOf(platform, app)) {
      const bytes = installer(name)
      writeFileSync(join(folder, name), bytes)
      sha256[name] = createHash('sha256').update(bytes).digest('hex')
    }
    writeFileSync(join(folder, 'release.json'), JSON.stringify({ platform, commit, version, sha256 }))
  }
  return { root, downloads, release }
}

const sign = (release, by = key, version = app.version) => {
  for (const name of updaters(app)) writeFileSync(join(release, `${name}.sig`), by.signature(join(release, name), version))
}

test('latest.json names every platform, with its own file and signature', () => {
  const { root, downloads, release } = made()
  put(gather(downloads, 'abc', app), release)
  sign(release)
  latest(release, undefined, app)
  const all = JSON.parse(readFileSync(join(release, 'latest.json'), 'utf8'))
  assert.equal(all.version, '2.0.0')
  assert.deepEqual(Object.keys(all.platforms), Object.keys(PLATFORMS))
  assert.equal(all.platforms['windows-x86_64'].url, 'https://github.com/o/r/releases/download/v2.0.0/Agent.Map_2.0.0_x64-setup.exe')
  assert.match(all.platforms['darwin-aarch64'].url, /\/Agent\.Map_2\.0\.0_aarch64\.app\.tar\.gz$/)
  assert.match(all.platforms['linux-x86_64'].url, /\/Agent\.Map_2\.0\.0_amd64\.AppImage$/)
  assert.equal(new Set(Object.values(all.platforms).map(one => one.url)).size, 5)
  rmSync(root, { recursive: true })
})

test('a missing platform, another commit or another version stops it, by name', () => {
  for (const [how, said] of [
    [{ without: 'darwin-x86_64' }, /darwin-x86_64: not built on GitHub/],
    [{ without: 'windows-x86_64' }, /windows-x86_64: not built on GitHub/],
    [{ commit: 'old' }, /linux-x86_64: built from commit old, not abc/],
    [{ version: '1.9.0' }, /version 1\.9\.0, not 2\.0\.0/],
  ]) {
    const { root, downloads, release } = made(how)
    assert.throws(() => gather(downloads, 'abc', app), said)
    rmSync(root, { recursive: true })
  }
})

test('no latest.json from a signature that is missing, of another key or of another version', () => {
  const { root, downloads, release } = made()
  put(gather(downloads, 'abc', app), release)
  assert.throws(() => latest(release, undefined, app), /\.sig is missing/)
  sign(release, testKey(2))
  assert.throws(() => latest(release, undefined, app), /another key/)
  sign(release, key, '1.0.0')
  assert.throws(() => latest(release, undefined, app), /not signed as version 2\.0\.0/)
  rmSync(root, { recursive: true })
})

test('no latest.json from a signature that does not fit its file', () => {
  const { root, downloads, release } = made()
  put(gather(downloads, 'abc', app), release)
  // The same id of a key, but another key.
  sign(release, testKey(1))
  assert.throws(() => latest(release, undefined, app), /does not fit/)
  sign(release)
  const [name] = namesOf('linux-x86_64', app)
  const bytes = readFileSync(join(release, name))
  bytes[1000] = 1
  writeFileSync(join(release, name), bytes)
  assert.throws(() => latest(release, undefined, app), /linux-x86_64: .*does not fit/)
  assert.ok(!existsSync(join(release, 'latest.json')))
  rmSync(root, { recursive: true })
})

test('a release has to be newer than the published one, number by number', () => {
  assert.ok(isNewer('1.1.0', 'v1.0.3'))
  assert.ok(isNewer('1.0.10', 'v1.0.9'))
  assert.ok(!isNewer('1.0.3', 'v1.0.3'))
  assert.ok(!isNewer('1.0.9', 'v1.0.10'))
  assert.throws(() => isNewer('1.1.0', 'nightly'), /nightly/)
})

test('an empty, short or wrong file is no release', () => {
  for (const platform of Object.keys(PLATFORMS)) {
    for (const name of namesOf(platform, app)) {
      const { root, downloads } = made()
      const file = join(downloads, `release-${platform}`, name)
      for (const bytes of [Buffer.alloc(0), installer(name).subarray(0, 1000), Buffer.alloc(600_000, 'x')]) {
        writeFileSync(file, bytes)
        assert.throws(() => gather(downloads, 'abc', app), new RegExp(`${platform}: `), name)
      }
      rmSync(root, { recursive: true })
    }
  }
})

test("a file that is not the one GitHub built is refused, and one with no SHA-256 told for it", () => {
  const { root, downloads, release } = made()
  const folder = join(downloads, 'release-linux-x86_64')
  const [name] = namesOf('linux-x86_64', app)
  const bytes = installer(name)
  bytes[1000] = 1
  writeFileSync(join(folder, name), bytes)
  assert.throws(() => gather(downloads, 'abc', app), /linux-x86_64: .*not the file GitHub built/)
  writeFileSync(join(folder, 'release.json'), JSON.stringify({ platform: 'linux-x86_64', commit: 'abc', version: app.version }))
  assert.throws(() => gather(downloads, 'abc', app), /linux-x86_64: .*not the file GitHub built/)
  rmSync(root, { recursive: true })
})

test('stage tells each file it leaves by its SHA-256', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-'))
  const [name] = namesOf('linux-x86_64', app)
  mkdirSync(join(root, 'bundle/appimage'), { recursive: true })
  writeFileSync(join(root, 'bundle/appimage', name), 'abc')
  stage('linux-x86_64', join(root, 'bundle'), join(root, 'out'), 'c', app)
  const told = JSON.parse(readFileSync(join(root, 'out/release.json'), 'utf8'))
  assert.deepEqual(told.sha256, { [name]: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })
  rmSync(root, { recursive: true })
})
