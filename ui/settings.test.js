// node --test ui/settings.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { escapeOf, initSettings, tabAfter } from './settings.js'

test('the arrows go round the tabs, and Home and End to the ends', () => {
  assert.equal(tabAfter('ArrowRight', 0, 4), 1)
  assert.equal(tabAfter('ArrowRight', 3, 4), 0)
  assert.equal(tabAfter('ArrowLeft', 0, 4), 3)
  assert.equal(tabAfter('Home', 2, 4), 0)
  assert.equal(tabAfter('End', 0, 4), 3)
  assert.equal(tabAfter('Enter', 0, 4), null)
})

test('Escape closes one thing at a time', () => {
  const at = over => escapeOf({ isSettings: false, isAsking: false, isHistory: false, hasDetail: false, ...over })
  assert.equal(at({ isSettings: true, isAsking: true, hasDetail: true }), 'cancel-delete')
  assert.equal(at({ isSettings: true, hasDetail: true }), 'map')
  assert.equal(at({ hasDetail: true }), 'close-detail')
  // The dialog is closed by the browser, and nothing under it with it.
  assert.equal(at({ isHistory: true, hasDetail: true }), null)
  assert.equal(at({}), null)
})

test('it opens on the first tab, then on the one last used, with the focus on it', () => {
  let focused
  const node = (id, controls) => ({
    id,
    hidden: true,
    attributes: { 'aria-controls': controls },
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    },
    getAttribute(name) {
      return this.attributes[name]
    },
    focus() {
      focused = id
    },
  })
  const tabs = ['look', 'agents'].map(name => node(`tab-${name}`, `panel-${name}`))
  const nodes = Object.fromEntries(['panel-look', 'panel-agents', 'settings-body', 'settings-page'].map(id => [`#${id}`, node(id)]))
  nodes['#settings-page'].querySelectorAll = () => tabs
  globalThis.document = { querySelector: selector => nodes[selector] }
  const settings = initSettings(() => {})
  const chosen = () => tabs.filter(tab => tab.attributes['aria-selected'] === 'true').map(tab => [tab.id, tab.tabIndex])

  settings.open()
  assert.deepEqual([chosen(), focused], [[['tab-look', 0]], 'tab-look'])
  tabs[0].onkeydown({ key: 'ArrowRight', preventDefault() {} })
  assert.deepEqual([chosen(), focused, tabs[0].tabIndex], [[['tab-agents', 0]], 'tab-agents', -1])
  assert.deepEqual([nodes['#panel-look'].hidden, nodes['#panel-agents'].hidden], [true, false])
  settings.close()
  assert.equal(settings.isOpen(), false)
  settings.open()
  assert.deepEqual([chosen(), focused], [[['tab-agents', 0]], 'tab-agents'])
})
