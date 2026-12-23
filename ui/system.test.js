// node --test ui/system.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { systemOf, wordsFor } from './system.js'

test('the words fit the system the page runs on', () => {
  const agents = {
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36 Edg/140',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  }
  for (const [system, agent] of Object.entries(agents)) assert.equal(systemOf(agent), system)
  assert.equal(wordsFor('windows').autostart, 'Start with Windows')
  assert.equal(wordsFor('windows').removal, '')
  for (const system of ['mac', 'linux']) {
    assert.doesNotMatch(wordsFor(system).autostart, /Windows/)
    assert.match(wordsFor(system).removal, /Disconnect/)
  }
})
