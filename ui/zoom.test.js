// node --test ui/zoom.test.js
// The map under CSS zoom, as Chromium measures it and as WebKit before standardized zoom does: the first
// tells an element's box in the window's pixels, the second in the element's own.
import assert from 'node:assert/strict'
import { test } from 'node:test'

/** A page with only what ui/layout.js and ui/lines.js ask of one. Sizes are given in own pixels. */
function page(isOwnPixels) {
  const app = element({ isUnderApp: true, box: { left: 0, top: 0, width: 500, height: 1000 } })
  app.contains = node => node.isUnderApp
  function element({ isUnderApp = false, box, ...more } = {}) {
    const node = {
      isUnderApp,
      style: { setProperty() {} },
      dataset: {},
      children: [],
      classList: { toggle() {}, contains: () => false },
      attributes: {},
      offsetHeight: 0,
      append: (...own) => node.children.push(...own),
      replaceChildren: (...own) => (node.children = own),
      insertBefore: child => node.children.push(child),
      setAttribute: (name, value) => (node.attributes[name] = value),
      getAttribute: name => node.attributes[name] ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      remove() {},
      getBoundingClientRect() {
        // Without a box of its own it is the probe, drawn at its own zoom.
        const own = box ?? { left: 0, top: 0, width: 10, height: 10 }
        const zoom = Number(box ? (isUnderApp ? app.style.zoom : 1) : node.style.zoom) || 1
        const by = isOwnPixels ? 1 : zoom
        const [left, top, width, height] = [own.left, own.top, own.width, own.height].map(value => value * by)
        return { left, top, width, height, right: left + width, bottom: top + height }
      },
      ...more,
    }
    return node
  }
  const under = box => element({ isUnderApp: true, box })
  const name = under({ left: 40, top: 200, width: 60, height: 20 })
  const section = element()
  section.parentNode = { children: [section] }
  const agent = under({ left: 30, top: 190, width: 300, height: 50 })
  Object.assign(agent, { dataset: { id: 'a' }, closest: () => section, querySelector: () => name })
  const ids = {
    app,
    groups: element(),
    lines: element(),
    map: under({ left: 24, top: 40, width: 450, height: 900 }),
    claude: under({ left: 24, top: 40, width: 450, height: 60 }),
  }
  const root = element()
  globalThis.document = {
    documentElement: root,
    body: element(),
    hidden: false,
    getElementById: id => ids[id],
    createElement: () => element(),
    createElementNS: () => element(),
    querySelectorAll: () => [agent],
  }
  globalThis.matchMedia = () => ({ matches: true })
  globalThis.innerWidth = 560
  globalThis.innerHeight = 760
  // As the settings' button is in the mini view: beside #app, which keeps the zoom it last had.
  ids.outside = element({ box: { left: 500, top: 10, width: 30, height: 30 } })
  return ids
}

async function fitted(isOwnPixels) {
  const ids = page(isOwnPixels)
  const layout = await import(`./layout.js?${isOwnPixels}`)
  layout.fit([{ line: 'x', title: 'x', agents: [{ id: 'a' }] }], new Map([['a', {}]]), 'k', true)
  return Number(ids.app.style.zoom)
}

async function drawn(isOwnPixels) {
  const ids = page(isOwnPixels)
  ids.app.style.zoom = 0.5
  const { drawLines } = await import(`./lines.js?${isOwnPixels}`)
  drawLines([{ agents: [{ id: 'a', isOnline: true, from: [{ kind: null, isMoving: false }] }] }], 0.5)
  return ids.lines.children.map(node => node.attributes)
}

test('the map is drawn as large, whichever way boxes are measured', async () => {
  const [chromium, webkit] = [await fitted(false), await fitted(true)]
  // 1000 of its own pixels, and room for two more at work, in 760 of the window's.
  assert.ok(Math.abs(chromium - 0.683) < 0.01, `${chromium}`)
  assert.equal(webkit, chromium)
})

test('the lines run to the same places, whichever way boxes are measured', async () => {
  const chromium = await drawn(false)
  const stop = chromium.find(one => one.r === 6)
  assert.deepEqual([stop.cx, stop.cy], [6, 170])
  assert.deepEqual(await drawn(true), chromium)
})

test('only what the zoom is on is measured by it', async () => {
  const { rectOf } = await import('./rect.js')
  for (const isOwnPixels of [false, true]) {
    const ids = page(isOwnPixels)
    ids.app.style.zoom = 0.5
    assert.equal(rectOf(ids.outside).bottom, 40, 'outside #app')
    assert.equal(rectOf(ids.claude).bottom, 50, 'under it')
    ids.app.hidden = true
    assert.equal(rectOf(ids.outside).bottom, 40, 'with the map away')
  }
})
