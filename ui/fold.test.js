// node --test ui/fold.test.js
// Where the map would get too small to read, the unused plugins' agents fold into one row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// What of a box at work is gone while it is measured as idle is as ui/style.css has it.
const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8')
const isFootGone = /\.is-idle \.agent \.foot\b/.test(css)
const isTaskGone = /\.is-idle \.agent \.task\b/.test(css)
const isPaddingGone = /\.is-idle \.agent\.is-online > button \{\s*padding-block: 6px;/.test(css)

/** How much taller a box at work is: its task, and when plain its foot and padding too. */
function tallerOf(box, app) {
  if (!box.isOnline) return 0
  const isIdle = app.classes.has('is-idle')
  const task = isIdle && isTaskGone ? 0 : 1
  if (app.classes.has('is-compact')) return 28 * task
  return 27 * task + (isIdle && isFootGone ? 0 : 22) + (isIdle && isPaddingGone ? 0 : 7)
}

/** A page with only what ui/layout.js asks of one: the map is as tall as its longest column. */
function page(compactRow) {
  const element = (more = {}) => {
    const node = {
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      classes: new Set(),
      classList: {
        toggle: (name, on) => (on ? node.classes.add(name) : node.classes.delete(name)),
        add: name => node.classes.add(name),
        remove: name => node.classes.delete(name),
      },
      offsetHeight: 0,
      append: (...own) => node.children.push(...own),
      replaceChildren: (...own) => (node.children = own),
      setAttribute: (name, value) => (node.attributes[name] = String(value)),
      querySelectorAll: () => [],
      contains: () => false,
      remove() {},
      // Twice as wide as styled, as ui/rect.js sees where boxes are told in the window's pixels.
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }),
      ...more,
    }
    return node
  }
  const groups = element()
  // A title and one for each row, 60 of its own pixels each, under 200 for the rest.
  const height = () => {
    const of = box => (app.classes.has('is-compact') ? compactRow : 60) + tallerOf(box, app)
    return ids.above + 200 + Math.max(0, ...groups.children.map(column => column.children.reduce((sum, section) => sum + section.children.reduce((all, box) => all + of(box), 0), 0)))
  }
  const app = element({
    contains: () => true,
    getBoundingClientRect() {
      const by = Number(app.style.zoom) || 1
      return { left: 0, top: 0, width: 560, height: height() * by }
    },
  })
  const ids = { app, groups, above: 0 }
  globalThis.document = {
    documentElement: element(),
    body: element(),
    getElementById: id => ids[id],
    createElement: tag => {
      const node = element()
      // ui/layout.js counts the ones at work in each column.
      if (tag === 'div') node.querySelectorAll = () => node.children.flatMap(section => section.children.filter(box => box.isOnline))
      return node
    },
  }
  globalThis.innerWidth = 560
  globalThis.innerHeight = 760
  return Object.assign(ids, { root: document.documentElement, element })
}

const agent = (id, over = {}) => ({ id, isOnline: false, active: [], past: [], ...over })
const many = (count, name) => Array.from({ length: count }, (_, i) => agent(`${name}${i}`))
const groupsWith = (own, others) => [
  { line: 'yours', title: 'Your agents', agents: own },
  { line: 'other', title: 'Other agents', agents: others },
]

let pages = 0
async function mapOf(groups, { compactRow = 60 } = {}) {
  const ids = page(compactRow)
  const layout = await import(`./layout.js?fold${++pages}`)
  const row = ids.element()
  const boxes = new Map()
  boxes.set(layout.FOLD, row)
  const draw = (now = groups, { isCalm = true, tab = 'a', notice = '' } = {}) => {
    // The notice stands above the map, as tall as this.
    ids.above = notice ? 150 : 0
    const agents = now.flatMap(group => group.agents)
    for (const one of agents) {
      if (!boxes.has(one.id)) {
        const box = ids.element({ id: one.id })
        box.firstChild = { focus: () => (document.activeElement = box) }
        boxes.set(one.id, box)
      }
      boxes.get(one.id).isOnline = one.isOnline
    }
    layout.fit(now, boxes, [notice, agents.map(one => one.isOnline)], isCalm, [tab, notice])
    const shown = ids.groups.children.flatMap(column => column.children.flatMap(section => section.children.slice(1)))
    return { agents: shown.filter(one => one !== row).map(one => one.id), hasRow: shown.includes(row), zoom: Number(ids.app.style.zoom) }
  }
  return Object.assign(ids, { layout, row, draw })
}

test('only unused plugin agents fold', async () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} }
  const { foldOf } = await import('./model.js')
  const run = {}
  const groups = [
    { line: 'yours', agents: [agent('own')] },
    { line: 'built-in', agents: [agent('Explore')] },
    { line: 'other', agents: [agent('idle'), agent('atWork', { isOnline: true, active: [run] }), agent('done', { past: [run] })] },
  ]
  const fold = foldOf(groups)
  assert.equal(fold.count, 1)
  assert.deepEqual(fold.groups.map(group => group.agents.map(one => one.id)), [['own'], ['Explore'], ['atWork', 'done']])
  // The group stays for its row, also with none of its agents left.
  assert.deepEqual(foldOf([{ line: 'other', agents: [agent('idle')] }]).groups, [{ line: 'other', agents: [] }])
})

test('a map that can be read is left as it is', async () => {
  const map = await mapOf(groupsWith(many(3, 'own'), many(3, 'other')))
  const { agents, hasRow, zoom } = map.draw()
  assert.equal(agents.length, 6)
  assert.equal(hasRow, false)
  assert.ok(zoom >= map.layout.READABLE)
})

test('one too small folds, opens into a page that scrolls, and folds again', async () => {
  const map = await mapOf(groupsWith(many(5, 'own'), many(26, 'other')))
  const folded = map.draw()
  assert.equal(folded.agents.length, 5)
  assert.equal(map.row.textContent, '+26 more')
  assert.equal(map.row.attributes['aria-expanded'], 'false')
  assert.ok(folded.zoom >= map.layout.READABLE)

  map.layout.toggleFold()
  const open = map.draw()
  assert.equal(open.agents.length, 31)
  assert.equal(map.row.textContent, 'Show fewer')
  assert.equal(map.row.attributes['aria-expanded'], 'true')
  assert.equal(open.zoom, map.layout.READABLE)
  assert.equal(map.root.style.overflow, 'auto')

  map.layout.toggleFold()
  assert.deepEqual(map.draw(), folded)
  assert.equal(map.root.style.overflow, 'hidden')
})

test('a folded agent that does something appears', async () => {
  const own = many(5, 'own')
  const others = many(26, 'other')
  const map = await mapOf(groupsWith(own, others))
  map.draw()
  // Done between two looks: nothing else tells of it.
  others[7] = agent('other7', { past: [{}] })
  const { agents } = map.draw(groupsWith(own, others))
  assert.ok(agents.includes('other7'))
  assert.equal(map.row.textContent, '+25 more')
})

test('what is left after folding still shrinks to fit', async () => {
  const map = await mapOf(groupsWith(many(20, 'own'), many(10, 'other')))
  const { agents, zoom } = map.draw()
  assert.equal(agents.length, 20)
  assert.ok(zoom < map.layout.READABLE)
  assert.equal(map.root.style.overflow, 'hidden')
})

/** The groups with the first so many of one's own at work. */
const working = (own, others, count) => groupsWith(own.map((one, i) => (i < count ? { ...one, isOnline: true, active: [{}] } : one)), others)
/** As ui/main.js draws it: calm with no more than two at work. */
const drawWorking = (map, own, others, count, tab) => map.draw(working(own, others, count), { isCalm: count <= 2, tab })

/** Never folds and unfolds by turns, and is never too small with the unused ones still shown. */
function assertSteady(map, seen) {
  for (const one of seen) if (!one.hasRow) assert.ok(one.zoom >= map.layout.READABLE, `${one.zoom} unfolded`)
  const folds = seen.map(one => one.hasRow)
  assert.ok(folds.indexOf(true) < 0 || !folds.slice(folds.indexOf(true)).includes(false), `${folds}`)
}

const own = many(6, 'own')
const others = many(4, 'other')
for (const [name, counts] of [
  ['a third agent starting and ending', [0, 3, 0, 3, 2, 3, 0]],
  ['a crowd that grows', [0, 1, 2, 3, 4, 5, 6, 3, 0]],
  ['a crowd that was there first', [6, 5, 3, 2, 0, 3, 6]],
]) {
  test(`${name} does not fold and unfold the map by turns`, async () => {
    const map = await mapOf(groupsWith(own, others))
    assertSteady(map, counts.map(count => drawWorking(map, own, others, count)))
  })
}

test('two tabs with the same agents do not take each other\'s answer', async () => {
  for (const order of [['busy', 'calm'], ['calm', 'busy']]) {
    const map = await mapOf(groupsWith(own, others))
    const seen = { busy: [], calm: [] }
    for (const tab of [...order, ...order, ...order]) seen[tab].push(drawWorking(map, own, others, tab === 'busy' ? 6 : 0, tab))
    assertSteady(map, seen.busy)
    assertSteady(map, seen.calm)
    assert.ok(seen.busy.every(one => one.hasRow))
    assert.ok(seen.calm.every(one => !one.hasRow))
  }
})

test('an open map stays open while agents start and stop', async () => {
  const map = await mapOf(groupsWith(own, others))
  drawWorking(map, own, others, 6)
  map.layout.toggleFold()
  for (const count of [6, 3, 0, 1, 6, 0]) {
    const { hasRow, zoom } = drawWorking(map, own, others, count)
    assert.deepEqual([hasRow, zoom], [true, map.layout.READABLE], `${count} at work`)
  }
  // Also as the unused ones start, until there would be too few to fold.
  const busy = others.map((one, i) => (i ? { ...one, isOnline: true, active: [{}] } : one))
  assert.equal(map.draw(groupsWith(own, busy), { isCalm: false }).zoom, map.layout.READABLE)
  assert.equal(map.row.textContent, 'Show fewer')
})

test('one unused agent alone is not folded', async () => {
  const map = await mapOf(groupsWith(many(20, 'own'), many(1, 'other')))
  assert.equal(map.draw().hasRow, false)
})

test('a compact map of all that can be read is taken before folding', async () => {
  // Plain it comes to 0.66 and compact to 0.72, which counts for less than the plain.
  const map = await mapOf(groupsWith(many(8, 'own'), many(4, 'other')), { compactRow: 57 })
  const { agents, hasRow, zoom } = map.draw()
  assert.deepEqual([agents.length, hasRow], [12, false])
  assert.ok(zoom >= map.layout.READABLE)
})

test('focus on a row that goes away moves to the agent beside it', async () => {
  const few = many(5, 'own')
  const map = await mapOf(groupsWith(few, many(26, 'other')))
  const groups = document.getElementById('groups')
  groups.contains = () => true
  map.draw()
  document.activeElement = map.row
  map.draw(groupsWith(few, many(2, 'left')))
  assert.equal(document.activeElement.id, 'left1')
})

test('one or two that have run before and work again fold nothing that fits', async () => {
  const mine = own.map(one => ({ ...one, past: [{}] }))
  for (const count of [1, 2]) {
    const map = await mapOf(groupsWith(mine, others), { compactRow: 65 })
    const { hasRow, zoom } = drawWorking(map, mine, others, count)
    assert.equal(hasRow, false, `${count} at work`)
    assert.ok(zoom >= map.layout.READABLE)
  }
})

test('a notice that comes and goes leaves nothing folded', async () => {
  const map = await mapOf(groupsWith(own, others))
  assert.equal(map.draw().hasRow, false)
  assert.equal(map.draw(undefined, { notice: 'Could not read the sessions' }).hasRow, true)
  assert.equal(map.draw().hasRow, false)
})

test('a map with every list left out has no boxes and no row', async () => {
  const map = await mapOf(groupsWith(many(3, 'own'), many(20, 'other')))
  assert.equal(map.draw().hasRow, true)
  const bare = map.draw([])
  assert.deepEqual([bare.agents, bare.hasRow], [[], false])
  assert.equal(map.draw().hasRow, true)
})
