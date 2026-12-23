// node --test ui/theme.test.js
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')

/** A style rule's declarations, as far as ui/theme.js asks. */
function styleOf(values) {
  const style = { getPropertyValue: name => values[name], setProperty: (name, value) => (values[name] = value) }
  style[Symbol.iterator] = () => Object.keys(values)[Symbol.iterator]()
  return style
}

test('without light-dark() the colour that goes is put in, and again when it changes', () => {
  const values = { '--ink': 'light-dark(#111111, #eeeeee)', '--gap': '4px' }
  const root = { dataset: {}, style: { colorScheme: '' } }
  const system = { matches: true, addEventListener: (name, listen) => (system.changed = listen) }
  let onLoad, onPicked
  vm.runInNewContext(read('theme.js'), {
    window: {},
    localStorage: { getItem: () => null },
    document: { documentElement: root, styleSheets: [{ cssRules: [{ style: styleOf(values) }, {}] }] },
    CSS: { supports: () => false },
    matchMedia: () => system,
    MutationObserver: class {
      constructor(listen) {
        onPicked = listen
      }
      observe() {}
    },
    addEventListener: (name, listen) => (onLoad = listen),
  })
  onLoad()
  assert.equal(values['--ink'], '#eeeeee')
  system.matches = false
  system.changed()
  assert.equal(values['--ink'], '#111111')
  root.style.colorScheme = 'dark'
  onPicked()
  assert.equal(values['--ink'], '#eeeeee')
  assert.equal(values['--gap'], '4px')
})

test('every light-dark() is one the stand-in reads: two plain colours in a custom property', () => {
  for (const file of ['style.css', 'themes.css']) {
    for (const line of read(file).split('\n').filter(line => line.includes('light-dark('))) {
      assert.match(line.trim(), /^--[\w-]+: light-dark\(#\w+, #\w+\);$/, `${file}: ${line}`)
    }
  }
})
