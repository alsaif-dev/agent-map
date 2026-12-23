// A throwaway signing key for the tests, signing as `tauri signer sign` does: a minisign text, in base64.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'

const text = lines => Buffer.from(lines.join('\n')).toString('base64')

export function testKey(id = 1) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const named = (kind, bytes) => Buffer.concat([Buffer.from(kind), Buffer.alloc(8, id), bytes]).toString('base64')
  const pubkey = text(['untrusted comment: k', named('Ed', Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url'))])
  const signature = (file, version) => {
    const signed = sign(null, createHash('blake2b512').update(readFileSync(file)).digest(), privateKey)
    const comment = `timestamp:1\tfile:f\tversion:${version}`
    const whole = sign(null, Buffer.concat([signed, Buffer.from(comment)]), privateKey)
    return text(['untrusted comment: s', named('ED', signed), `trusted comment: ${comment}`, whole.toString('base64')])
  }
  return { pubkey, signature }
}
