// node --test ui/connect.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'

/** Just enough of the page to draw into. */
const node = tag => ({
  tag,
  textContent: '',
  dataset: {},
  nodes: [],
  setAttribute() {},
  contains: () => false,
  querySelector: () => null,
  replaceChildren(...nodes) {
    this.nodes = nodes
  },
})
const parts = { '#claude-code': node('div'), '#offer': node('div') }
globalThis.document = { createElement: node, querySelector: selector => parts[selector] }
let answer
globalThis.window = { __TAURI__: { core: { invoke: async () => answer() } } }
const { drawConnect, emptyNotice, look } = await import('./connect.js')

const said = root => root.nodes.filter(one => !one.hidden).map(one => one.textContent).join('\n')

test('a check that fails after one that worked gives the reason, a way to try again and the commands', async () => {
  answer = () => ({ state: 'connected', folder: 'C:/x', ours: true, own: 'C:/x', isListed: true, written: true })
  await look()
  drawConnect(true)
  assert.match(said(parts['#claude-code']), /Connected\./)
  for (const failure of [{ reason: 'it took too long', own: 'C:/x' }, 'it took too long']) {
    answer = () => Promise.reject(failure)
    await look()
    for (const root of Object.values(parts)) {
      assert.doesNotMatch(said(root), /Connected/)
      assert.match(said(root), /it took too long[\s\S]*Try again[\s\S]*marketplace add "C:\/x"/)
    }
    assert.equal(parts['#offer'].hidden, false)
    assert.match(emptyNotice(), /could not check/)
  }
})
