// node --test scripts/release-files.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gather, isNewer, latest, namesOf, PLATFORMS, updaters } from './release-files.mjs'

const text = lines => Buffer.from(lines.join('\n')).toString('base64')
const keyLine = id => Buffer.concat([Buffer.from('Ed'), Buffer.alloc(8, id), Buffer.alloc(32)]).toString('base64')
const signature = (id, version) =>
  text(['untrusted comment: s', keyLine(id), `trusted comment: timestamp:1\tfile:f\tversion:${version}`, 'x'])
const app = {
  productName: 'Agent Map',
  version: '2.0.0',
  plugins: {
    updater: {
      pubkey: text(['untrusted comment: k', keyLine(1)]),
      endpoints: ['https://github.com/o/r/releases/latest/download/latest.json'],
    },
  },
}

/** What GitHub's downloads and the local build leave. */
function made({ without, commit = 'abc', version = app.version } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-'))
  const [downloads, built, release] = ['downloads', 'nsis', 'release'].map(name => join(root, name))
  for (const platform of Object.keys(PLATFORMS)) {
    const isLocal = platform === 'windows-x86_64'
    const folder = isLocal ? built : join(downloads, `release-${platform}`)
    mkdirSync(folder, { recursive: true })
    if (platform === without) continue
    for (const name of namesOf(platform, app)) writeFileSync(join(folder, name), platform)
    if (!isLocal) writeFileSync(join(folder, 'release.json'), JSON.stringify({ platform, commit, version }))
  }
  return { root, downloads, built, release }
}

const sign = (release, id = 1, version = app.version) => {
  for (const name of updaters(app)) writeFileSync(join(release, `${name}.sig`), signature(id, version))
}

test('latest.json names every platform, with its own file and signature', () => {
  const { root, downloads, built, release } = made()
  gather(downloads, built, release, 'abc', app)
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
    [{ without: 'windows-x86_64' }, /windows-x86_64: .*x64-setup\.exe is missing/],
    [{ commit: 'old' }, /linux-x86_64: built from commit old, not abc/],
    [{ version: '1.9.0' }, /version 1\.9\.0, not 2\.0\.0/],
  ]) {
    const { root, downloads, built, release } = made(how)
    assert.throws(() => gather(downloads, built, release, 'abc', app), said)
    // Told before anything is built here, all but what only the build here can lack.
    if (how.without !== 'windows-x86_64') assert.throws(() => gather(downloads, null, null, 'abc', app), said)
    rmSync(root, { recursive: true })
  }
})

test('no latest.json from a signature that is missing, of another key or of another version', () => {
  const { root, downloads, built, release } = made()
  gather(downloads, built, release, 'abc', app)
  assert.throws(() => latest(release, undefined, app), /\.sig is missing/)
  sign(release, 2)
  assert.throws(() => latest(release, undefined, app), /another key/)
  sign(release, 1, '1.0.0')
  assert.throws(() => latest(release, undefined, app), /not signed as version 2\.0\.0/)
  rmSync(root, { recursive: true })
})

test('a release has to be newer than the published one, number by number', () => {
  assert.ok(isNewer('1.1.0', 'v1.0.3'))
  assert.ok(isNewer('1.0.10', 'v1.0.9'))
  assert.ok(!isNewer('1.0.3', 'v1.0.3'))
  assert.ok(!isNewer('1.0.9', 'v1.0.10'))
  assert.throws(() => isNewer('1.1.0', 'nightly'), /nightly/)
})
