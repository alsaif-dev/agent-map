// Fails where the app's three version numbers do not agree.
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../src-tauri/${file}`, import.meta.url), 'utf8')

const versions = {
  'tauri.conf.json': JSON.parse(read('tauri.conf.json')).version,
  'Cargo.toml': /^\[package\][^[]*?^version\s*=\s*"([^"]*)"/m.exec(read('Cargo.toml'))?.[1],
  'Cargo.lock': /^name = "agent-map"\r?\nversion = "([^"]*)"/m.exec(read('Cargo.lock'))?.[1],
}

const [first, ...rest] = Object.values(versions)
if (!first || rest.some(version => version !== first)) {
  console.error(`The versions do not agree: ${Object.entries(versions).map(([file, version]) => `${file} ${version}`).join(', ')}`)
  process.exit(1)
}
console.log(`Version ${first}`)
