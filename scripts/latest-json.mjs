// node scripts/latest-json.mjs [bundle folder]: writes latest.json beside the built installer, from its .sig.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const config = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
const { version, productName } = config
const folder = process.argv[2] ?? join(root, 'src-tauri/target/release/bundle/nsis')
const installer = `${productName}_${version}_x64-setup.exe`
const signature = readFileSync(join(folder, `${installer}.sig`), 'utf8').trim()
// The release is tagged v<version>. GitHub turns the spaces of an uploaded file's name into dots.
const releases = config.plugins.updater.endpoints[0].replace('/latest/download/latest.json', '/download')
const url = `${releases}/v${version}/${installer.replaceAll(' ', '.')}`
const latest = { version, pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': { signature, url } } }
writeFileSync(join(folder, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`)
console.log(`${join(folder, 'latest.json')}\n${url}`)
