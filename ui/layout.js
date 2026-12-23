// Places the boxes, and sizes the whole map to fit the window with nothing to scroll.

import { rectOf } from './rect.js'

const MAX_COLUMNS = 6
/** Room for a long name, its model and effort, what it used and its running time on one row. */
const MIN_COLUMN = 450
const GAP = 28
/** Also where the first column's lines run. */
const PADDING = 24
const MAX_ZOOM = 1.5
const MIN_ZOOM = 0.3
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

/** How much taller the map gets with SPARE agents at work in any one column, in its own pixels. */
function roomFor(isCompact) {
  const columns = [...root.children].map(column => ({
    height: [...column.children].reduce((sum, section) => sum + section.offsetHeight, 0),
    more: Math.max(0, SPARE - column.querySelectorAll('.is-online').length) * GROWTH[isCompact],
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

/**
 * Tries each number of columns, plain and compact, and keeps the one that can be drawn largest. That
 * layout then stays until it no longer fits, the window is resized, or one chosen for a crowd is no
 * longer needed: `isCalm` says that no session has more than SPARE agents at work.
 */
export function fit(groups, boxes, key, isCalm) {
  const now = JSON.stringify([innerWidth, innerHeight, isCalm, key])
  if (fitted === now) return
  fitted = now
  const focused = root.contains(document.activeElement) ? document.activeElement : undefined

  const agents = groups.reduce((sum, group) => sum + group.agents.length, 0)
  const heldKey = JSON.stringify([innerWidth, innerHeight])
  if (held.key === heldKey && (held.isCalm || !isCalm)) {
    place(groups, boxes, held)
    if (fits(held.zoom)) {
      focused?.focus({ preventScroll: true })
      return
    }
  }

  let best = { columns: 1, isCompact: true, zoom: MIN_ZOOM, score: 0 }
  for (const isCompact of [false, true]) {
    for (let columns = 1; columns <= Math.max(1, Math.min(MAX_COLUMNS, agents)); columns++) {
      const weight = isCompact ? COMPACT : 1
      const widest = Math.min(MAX_ZOOM, innerWidth / (2 * PADDING + columns * MIN_COLUMN + (columns - 1) * GAP))
      let low = Math.max(MIN_ZOOM, (best.score / weight) * 1.02)
      if (widest <= low) continue
      place(groups, boxes, { columns, isCompact })
      const room = roomFor(isCompact)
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

  place(groups, boxes, best)
  zoom = best.zoom
  const isFit = fits(zoom)
  // One with no agents says nothing of what the others need, and one that overflows is tried again.
  held = { ...best, isCalm, key: agents && isFit ? heldKey : '' }
  // Only a window too small for even the smallest size scrolls.
  document.documentElement.style.overflow = isFit ? 'hidden' : 'auto'
  focused?.focus({ preventScroll: true })
}
