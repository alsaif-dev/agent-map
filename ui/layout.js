// Places the boxes, and sizes the whole map to fit the window with nothing to scroll.

import { foldOf, listChoice } from './model.js'
import { rectOf } from './rect.js'

const MAX_COLUMNS = 6
/** Room for a long name, its model and effort, what it used and its running time on one row. */
const MIN_COLUMN = 450
const GAP = 28
/** Also where the first column's lines run. */
const PADDING = 24
const MAX_ZOOM = 1.5
const MIN_ZOOM = 0.3
/** Drawn smaller, the text is hard to read: the unused plugins' agents are folded away first. */
export const READABLE = 0.7
/** Compact boxes hide text, so they win only where they let the rest be clearly larger. */
const COMPACT = 0.9
/** Room is kept for this many agents at work, so that one starting, or a tab with some, changes no sizes. */
export const SPARE = 2
/** How much taller a box gets while its agent works, plain and compact. */
const GROWTH = { false: 56, true: 28 }

const app = document.getElementById('app')
const root = document.getElementById('groups')
let fitted = ''
/** The layout in use, kept from one session to the next so that changing tabs moves nothing. */
let held = { key: '', columns: 1, isCompact: true, zoom: 0 }

/** What the row for the folded agents has in place of an agent's id, also among the boxes. */
export const FOLD = Symbol('fold')
/** Whether the folded agents are shown. Kept only while the app runs. */
let isOpen = false
/** The window's size that the two below were found at. */
let sizedFor = ''
/** The tabs, with what is above their map, and their agents that have folded: they stay so, whatever starts or stops. */
const folded = new Set()
/** Those found readable with all of them shown, and nobody at work. */
const readable = new Set()

export function toggleFold() {
  isOpen = !isOpen
}

/** How much larger than its own pixels the map is drawn. */
export let zoom = 1

/** The groups by column. With more columns than groups, the longest are cut, each part with a line of its own. */
function columnsOf(groups, count) {
  if (count <= groups.length) {
    return Array.from({ length: count }, (_, c) => groups.filter((_, i) => i % count === c))
  }
  const parts = groups.map(() => 1)
  for (let n = groups.length; n < count; n++) {
    const sizes = groups.map((group, i) => group.agents.length / parts[i])
    parts[sizes.indexOf(Math.max(...sizes))] += 1
  }
  return groups.flatMap((group, i) => {
    const size = Math.ceil(group.agents.length / parts[i])
    return Array.from({ length: Math.ceil(group.agents.length / size) }, (_, part) => [
      { ...group, title: part ? '' : group.title, agents: group.agents.slice(part * size, (part + 1) * size) },
    ])
  })
}

function place(groups, boxes, { columns, isCompact }) {
  app.classList.toggle('is-compact', isCompact)
  root.replaceChildren(
    ...columnsOf(groups, columns).map(own => {
      const column = document.createElement('div')
      column.className = 'column'
      own.forEach(group => {
        const section = document.createElement('section')
        section.className = 'group'
        section.dataset.line = group.line
        const title = document.createElement('h2')
        // A part that goes on from the column before keeps the space, so the rows line up.
        title.textContent = group.title || '\u00a0'
        section.append(title, ...group.agents.map(agent => boxes.get(agent.id)))
        column.append(section)
      })
      return column
    }),
  )
}

/**
 * How much taller the map gets with SPARE agents at work in any one column, in its own pixels. With `isIdle`
 * those at work are drawn as if they were not, so all of SPARE is still to come.
 */
function roomFor(isCompact, isIdle) {
  const columns = [...root.children].map(column => ({
    height: [...column.children].reduce((sum, section) => sum + section.offsetHeight, 0),
    more: Math.max(0, SPARE - (isIdle ? 0 : column.querySelectorAll('.is-online').length)) * GROWTH[isCompact],
  }))
  const most = heights => Math.max(0, ...heights)
  return most(columns.map(one => one.height + one.more)) - most(columns.map(one => one.height))
}

function fits(size, room = 0) {
  app.style.zoom = size
  app.style.minHeight = ''
  const isFit = rectOf(app).height + room * size <= innerHeight
  // Fills the window, so what belongs at its bottom is there.
  app.style.minHeight = `${Math.floor(innerHeight / size)}px`
  return isFit
}

/** How large the map can be drawn with so many columns, for its width alone. */
const widestOf = columns => Math.min(MAX_ZOOM, innerWidth / (2 * PADDING + columns * MIN_COLUMN + (columns - 1) * GAP))

const sizeOf = groups => groups.reduce((sum, group) => sum + group.agents.length, 0)

/**
 * Tries each number of columns, plain and compact, for the one that can be drawn largest, of those that
 * reach `floor`. With none the score is 0.
 */
function bestOf(groups, boxes, { floor = MIN_ZOOM, isIdle = false } = {}) {
  app.classList.toggle('is-idle', isIdle)
  let best = { columns: 1, isCompact: true, zoom: MIN_ZOOM, score: 0 }
  for (const isCompact of [false, true]) {
    for (let columns = 1; columns <= Math.max(1, Math.min(MAX_COLUMNS, sizeOf(groups))); columns++) {
      const weight = isCompact ? COMPACT : 1
      const widest = widestOf(columns)
      let low = Math.max(floor, (best.score / weight) * 1.02)
      if (widest <= low) continue
      place(groups, boxes, { columns, isCompact })
      const room = roomFor(isCompact, isIdle)
      if (!fits(low, room)) continue
      let high = widest
      if (fits(high, room)) low = high
      while (high - low > 0.01) {
        const middle = (low + high) / 2
        if (fits(middle, room)) low = middle
        else high = middle
      }
      best = { columns, isCompact, zoom: low, score: low * weight }
    }
  }
  app.classList.toggle('is-idle', false)
  return best
}

/** At the readable size, in as few screens to scroll as its width allows. */
function showAll(groups, boxes) {
  let columns = Math.max(1, Math.min(MAX_COLUMNS, sizeOf(groups)))
  while (columns > 1 && widestOf(columns) < READABLE) columns -= 1
  place(groups, boxes, { columns, isCompact: false })
  zoom = Math.min(READABLE, widestOf(columns))
  document.documentElement.style.overflow = fits(zoom) ? 'hidden' : 'auto'
}

/**
 * The best layout then stays until it no longer fits, the window is resized, folding begins or ends, or one
 * chosen for a crowd is no longer needed: `isCalm` says that no session has more than SPARE agents at work.
 * With `canFold`, a layout that can be read comes before a larger weighted one, and where all the agents have
 * none it says false, for them to be folded.
 */
function showFitted(groups, boxes, isCalm, isFolding, canFold) {
  // Other lists need other room.
  const heldKey = JSON.stringify([innerWidth, innerHeight, isFolding, listChoice()])
  const isHeldSmall = canFold && !isFolding && held.zoom < READABLE
  if (held.key === heldKey && (held.isCalm || !isCalm) && !isHeldSmall) {
    place(groups, boxes, held)
    if (fits(held.zoom)) {
      // The open map may have left another size, and a page that scrolls.
      zoom = held.zoom
      document.documentElement.style.overflow = 'hidden'
      return true
    }
  }

  let best = bestOf(groups, boxes)
  if (canFold && best.zoom < READABLE) {
    const other = bestOf(groups, boxes, { floor: READABLE })
    if (other.score) best = other
    else if (!isFolding) return false
  }
  place(groups, boxes, best)
  zoom = best.zoom
  const isFit = fits(zoom)
  // One with no agents says nothing of what the others need, and one that overflows is tried again.
  held = { ...best, isCalm, key: sizeOf(groups) && isFit ? heldKey : '' }
  // Only a window too small for even the smallest size scrolls.
  document.documentElement.style.overflow = isFit ? 'hidden' : 'auto'
  return true
}

/**
 * Whether these agents of this tab are too many to show all of. Answered with nobody at work, so that one
 * starting changes nothing.
 */
function isTooMany(groups, boxes, set) {
  if (folded.has(set)) return true
  if (readable.has(set)) return false
  const isSmall = !bestOf(groups, boxes, { floor: READABLE, isIdle: true }).score
  if (isSmall) folded.add(set)
  else readable.add(set)
  return isSmall
}

/** `key` is all that the size of anything hangs on, and `tab` whose agents these are and what is above them. */
export function fit(groups, boxes, key, isCalm, tab) {
  const fold = foldOf(groups)
  const unfolded = fold.groups.map(group => group.agents.map(agent => agent.id))
  const now = JSON.stringify([innerWidth, innerHeight, isCalm, key, tab, isOpen, unfolded])
  if (fitted === now) return
  fitted = now
  const focused = root.contains(document.activeElement) ? document.activeElement : undefined
  // Trying sizes makes the page short for a moment, which would lose the place in one that scrolls.
  const page = document.documentElement
  const scrolled = page.scrollTop
  // Measured as most layouts are drawn: the scrollbar of an open map would take from the width.
  page.style.overflow = 'hidden'

  const size = JSON.stringify([innerWidth, innerHeight])
  if (sizedFor !== size) {
    sizedFor = size
    folded.clear()
    readable.clear()
  }
  const set = JSON.stringify([tab, groups.map(group => group.agents.map(agent => agent.id))])
  // Folding one saves no room, as the row takes its place.
  const canFold = fold.count > 1
  if (canFold) isTooMany(groups, boxes, set)
  // An open map stays open, also where so many have started that too few are left to fold.
  let isFolding = folded.has(set) && (canFold || isOpen)
  // With agents at work the map can be smaller than the answer foresaw.
  if (!isFolding && !showFitted(groups, boxes, isCalm, false, canFold)) {
    folded.add(set)
    isFolding = true
  }
  const row = boxes.get(FOLD)
  if (isFolding) {
    row.textContent = isOpen ? 'Show fewer' : `+${fold.count} more`
    row.setAttribute('aria-expanded', isOpen)
    const shown = (isOpen ? groups : fold.groups).map(group => (group.line === 'other' ? { ...group, agents: [...group.agents, { id: FOLD }] } : group))
    if (isOpen) showAll(shown, boxes)
    else showFitted(shown, boxes, isCalm, true, true)
  }

  // Where the row has gone, to the agent that was beside it.
  const beside = groups.findLast(group => group.line === 'other') ?? groups.at(-1)
  const next = focused && focused === row && !isFolding ? boxes.get(beside?.agents.at(-1)?.id)?.firstChild : focused
  next?.focus({ preventScroll: true })
  page.scrollTop = scrolled
}
