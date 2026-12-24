// Draws and moves the lines between the boxes, from where the boxes are.

import { rectOf } from './rect.js'

const NS = 'http://www.w3.org/2000/svg'
const BEND = 8
/** Lines run beside their boxes, in the window's margin or between two columns: this much of it is theirs. */
const GUTTER = 22
const LANE = 8

const svg = document.getElementById('lines')
const map = document.getElementById('map')
const drawn = new Map()

/**
 * Trains move in steps, by a clock of their own: an animation, even one of few steps, works at every
 * frame of the screen, which cost much of a processor core.
 */
const STEPS = 12
/** A dash and the gap after it, as ui/style.css has them. */
const PERIOD = 72
const calm = matchMedia('(prefers-reduced-motion: reduce)')
let clock
let step = 0

function move() {
  step = (step + 1) % STEPS
  svg.style.setProperty('--run', PERIOD - (PERIOD / STEPS) * step)
}

/** Runs the clock only while a train can be seen to move. */
export function pace() {
  const { classList } = document.documentElement
  // A minimized window is not told to the page: ui/main.js marks it.
  const isOn = !calm.matches && !classList.contains('is-away') && !classList.contains('is-mini') && !classList.contains('is-settings') && !document.hidden && svg.querySelector('.trains') !== null
  if (isOn === (clock !== undefined)) return
  if (isOn) clock = setInterval(move, 1000 / STEPS)
  else clock = clearInterval(clock)
}

/** Reuses the element of a key, so that a redraw changes only what moved. */
function shape(tag, key, className, line, attributes, used) {
  let node = drawn.get(key)
  if (!node) {
    node = document.createElementNS(NS, tag)
    drawn.set(key, node)
    svg.append(node)
  }
  node.setAttribute('class', className)
  node.dataset.line = line
  for (const [name, value] of Object.entries(attributes)) {
    if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value)
  }
  used.add(key)
}

/** Down (or up) a trunk and round the corner to a stop. */
function toStop(from, stop) {
  const way = stop.y >= from ? 1 : -1
  return `V${stop.y - way * BEND}Q${stop.trunk} ${stop.y} ${stop.trunk + BEND} ${stop.y}H${stop.x}`
}

export function drawLines(groups, zoom) {
  const used = new Set()
  const base = rectOf(map)
  // The page measures in the window's pixels, and the drawing is in the map's own.
  const x = at => (at - base.left) / zoom
  const y = at => (at - base.top) / zoom
  const claude = rectOf(document.getElementById('claude'))
  const [left, top] = [x(claude.left), y(claude.bottom)]
  const bus = top + 13
  const stops = new Map()

  for (const box of document.querySelectorAll('.agent')) {
    const section = box.closest('.group')
    const name = rectOf(box.querySelector('.name'))
    // A lower section's line runs outside those above it, so that none cross. One with no line takes no room.
    const busy = [...section.parentNode.children].filter(one => one.querySelector('.is-online'))
    const lane = Math.max(0, busy.indexOf(section))
    const edge = x(rectOf(box).left)
    // The lane nearest the boxes is for lines to another section, clear of the trunks.
    const step = Math.min(LANE, GUTTER / (busy.length + 1))
    const trunk = edge - step * (lane + 2)
    // Beside the first column there is no Claude above the trunk: it leaves from the side of the box.
    const side = top - 12 - lane * LANE
    stops.set(box.dataset.id, {
      line: section.dataset.line,
      trunk,
      exit: edge - step,
      start: trunk < left ? `M${left} ${side}H${trunk + BEND}Q${trunk} ${side} ${trunk} ${side + BEND}` : `M${trunk} ${top}`,
      x: edge,
      y: y((name.top + name.bottom) / 2),
    })
  }

  // An agent has a line only while it is in use.
  const online = groups.flatMap(group => group.agents).filter(agent => agent.isOnline)
  for (const agent of online) {
    const stop = stops.get(agent.id)
    for (const { kind: parent, isMoving } of agent.from) {
      const start = parent === agent.id ? undefined : stops.get(parent)
      let d = `${stop.start}${toStop(top, stop)}`
      if (start?.trunk === stop.trunk) d = `M${start.x} ${start.y}H${start.trunk}${toStop(start.y, stop)}`
      // To another section it runs beside its own line, and changes just under Claude.
      else if (start) d = `M${start.x} ${start.y}H${start.exit}V${bus}H${stop.trunk}${toStop(bus, stop)}`
      const key = `${parent ?? ''}>${agent.id}`
      shape('path', `route ${key}`, 'route', stop.line, { d }, used)
      if (isMoving) shape('path', `trains ${key}`, 'trains', stop.line, { d }, used)
    }
  }
  for (const agent of online) {
    const { line, x, y } = stops.get(agent.id)
    shape('circle', `stop ${agent.id}`, 'stop', line, { cx: x, cy: y, r: 6 }, used)
  }

  for (const [key, node] of drawn) {
    if (used.has(key)) continue
    node.remove()
    drawn.delete(key)
  }
  // Routes lie under trains, and stops on top.
  const order = ['route', 'trains', 'stop']
  const keys = [...drawn.keys()].sort((a, b) => order.indexOf(a.split(' ')[0]) - order.indexOf(b.split(' ')[0]))
  keys.forEach((key, i) => {
    const node = drawn.get(key)
    if (svg.children[i] !== node) svg.insertBefore(node, svg.children[i] ?? null)
  })
  pace()
}
