import { alertsOf } from './alerts.js'
import { fit, SPARE, zoom } from './layout.js'
import { drawLines } from './lines.js'
import {
  claudeOf,
  claudeShare,
  contextOf,
  duration,
  engineName,
  groupsOf,
  metersOf,
  miniOf,
  percentOf,
  sessionFrom,
  tabName,
  tokensOf,
  wordFor,
} from './model.js'

const { invoke, Channel } = window.__TAURI__.core
const $ = selector => document.querySelector(selector)

let sessions = []
let chosen = ''
/** The id of the agent whose details show. */
let opened = null
const boxes = new Map()

function el(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  // Strings go in as text, never as markup.
  node.append(...children)
  return node
}

/** Writes only what changed, so a selection or a scroll survives the next look. */
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text
  node.hidden = text === ''
}

const SHARE = "Its part of this session's usage, by the estimated price of its requests"

/** A percentage as a bar. Its number always stands beside it. */
function setBar(bar, percent) {
  bar.hidden = percent === undefined
  if (percent !== undefined) bar.firstChild.style.width = `${Math.min(100, percent)}%`
  bar.classList.toggle('is-high', percent >= 90)
}

const barOf = () => {
  const bar = el('span', 'bar', el('span'))
  bar.setAttribute('aria-hidden', 'true')
  return bar
}

/** The context by what fills it. Changed in place, so that a tooltip does not flicker. */
function drawContext(context) {
  const node = $('#meters .context')
  const { percent, used, compactAt, parts } = context
  const full = percent === undefined ? '' : percentOf(percent)
  setText(node.querySelector('.percent'), full)
  setText(node.querySelector('.size'), used)
  setText(node.querySelector('.at'), compactAt)
  const track = node.querySelector('.track')
  while (track.children.length > parts.length) track.lastChild.remove()
  parts.forEach(({ id, share, note }, i) => {
    const segment = track.children[i] ?? track.appendChild(el('span'))
    if (segment.dataset.part !== id) segment.dataset.part = id
    if (segment.title !== note) segment.title = note
    segment.style.flexBasis = `${share}%`
    segment.hidden = !(share > 0)
  })
  // Said in words too, so that color is not all that tells the parts apart.
  const said = [`Context ${full || used}`, ...parts.map(part => part.note)].join('. ')
  if (track.ariaLabel !== said) track.ariaLabel = said
}

function drawMeters(meters) {
  const root = $('#meters .limits')
  while (root.children.length > meters.length) root.lastChild.remove()
  meters.forEach(({ name, percent, note, isTimer }, i) => {
    if (!root.children[i]) root.append(el('div', 'meter', el('span', 'label'), el('span', 'value'), el('span', 'note'), barOf()))
    const [label, value, more, bar] = root.children[i].children
    setText(label, name)
    setText(value, percentOf(percent))
    setText(more, note)
    more.classList.toggle('timer', Boolean(isTimer))
    setBar(bar, percent)
  })
}

function drawTabs() {
  const nav = $('#sessions')
  const key = JSON.stringify(sessions.map(one => [one.sessionId, tabName(one)]))
  if (nav.dataset.key !== key) {
    nav.dataset.key = key
    const focused = nav.contains(document.activeElement) ? document.activeElement.dataset.id : undefined
    nav.replaceChildren(
      ...sessions.map(session => {
        const { sessionId } = session
        const name = tabName(session)
        const tab = el('button', '', el('span', 'tab-name', name), el('span'))
        tab.title = name
        tab.dataset.id = sessionId
        tab.onclick = () => {
          chosen = sessionId
          opened = null
          draw()
        }
        return tab
      }),
    )
    if (focused) [...nav.children].find(tab => tab.dataset.id === focused)?.focus()
  }
  for (const tab of nav.children) {
    const session = sessions.find(one => one.sessionId === tab.dataset.id)
    setText(tab.lastChild, claudeOf(session).state)
    if (session.sessionId === chosen) tab.setAttribute('aria-current', 'true')
    else tab.removeAttribute('aria-current')
  }
}

function boxOf({ id, name }) {
  if (!boxes.has(id)) {
    const button = el(
      'button',
      '',
      el('div', 'head', el('span', 'name', name), el('span', 'model'), el('span', 'used'), el('span', 'state')),
      el('p', 'task'),
      el('div', 'foot', el('p', 'action'), el('span', 'fill'), barOf()),
    )
    button.onclick = () => {
      opened = opened === id ? null : id
      draw()
    }
    const box = el('article', 'agent', button)
    box.dataset.id = id
    boxes.set(id, box)
  }
  return boxes.get(id)
}

function drawUsed(node, tokens, share) {
  setText(node, [tokens, share > 0 ? percentOf(share) : ''].filter(Boolean).join(', '))
  node.title = share > 0 ? SHARE : ''
}

function drawBox(agent) {
  const box = boxOf(agent)
  box.classList.toggle('is-online', agent.isOnline)
  box.classList.toggle('is-failed', agent.isFailed)
  box.firstChild.setAttribute('aria-expanded', opened === agent.id)
  for (const part of ['model', 'state', 'task', 'action']) setText(box.querySelector(`.${part}`), agent[part])
  box.querySelector('.task').title = agent.task ?? ''
  drawUsed(box.querySelector('.used'), agent.tokens, agent.share)
  const foot = box.querySelector('.foot')
  foot.hidden = !agent.isOnline
  const [, label, bar] = foot.children
  setText(label, agent.context === undefined ? '' : `Context ${percentOf(agent.context)}`)
  setBar(bar, agent.context)
  const of = agent.context === undefined ? '' : `Of its model's full ${tokensOf(agent.window)} context`
  for (const node of [label, bar]) if (node.title !== of) node.title = of
}

function close() {
  const id = opened
  opened = null
  draw()
  boxes.get(id)?.firstChild.focus()
}

/** Where a run's tokens went. */
function spentBy({ tokens, window, used }) {
  if (!tokens) return []
  const context = `${tokensOf(tokens)} tokens${window ? `, ${percentOf((tokens / window) * 100)} of its model's ${tokensOf(window)} context` : ''}`
  const all = used && used.input + used.cached + used.output
  if (!all) return [el('p', 'spent', context)]
  return [
    el('p', 'spent', context),
    el('p', 'spent', `All requests: ${tokensOf(used.input)} new, ${tokensOf(used.cached)} from cache, ${tokensOf(used.output)} written`),
  ]
}

function drawDetail(agent) {
  const node = $('#detail')
  node.hidden = !agent
  const key = agent ? JSON.stringify([agent.id, agent.about, agent.model, agent.past]) : ''
  if (node.dataset.key !== key) drawPast(node, key, agent)
  if (agent) drawNow(node.querySelector('.now'), agent)
}

/** Apart from the rest, as its times change each second. */
function drawNow(node, agent) {
  const key = JSON.stringify(agent.active)
  if (node.dataset.key === key) return
  node.dataset.key = key
  node.replaceChildren(
    ...agent.active.map(run =>
      el(
        'div',
        'run',
        el('div', 'head', el('span', '', run.title), el('span', 'state', run.now.state)),
        ...(run.now.action ? [el('p', 'result', run.now.action)] : []),
        ...spentBy(run),
      ),
    ),
  )
}

function drawPast(node, key, agent) {
  node.dataset.key = key
  const isFocused = node.contains(document.activeElement)
  if (!agent) return node.replaceChildren()
  const shut = el('button', 'shut', 'Close')
  shut.onclick = close
  node.replaceChildren(
    el('div', 'head', el('h2', 'name', agent.name), el('span', 'model', agent.model), shut),
    ...(agent.about ? [el('p', 'about', agent.about)] : []),
    el('div', 'now'),
    agent.past.length
      ? el(
          'ol',
          '',
          ...agent.past.slice(0, 10).map(run =>
            el(
              'li',
              run.status === 'failed' ? 'is-failed' : '',
              el(
                'div',
                'head',
                el('span', '', run.title),
                el('span', 'state', run.endedAt ? `${wordFor(run.status)} in ${duration(run.endedAt - run.startTime)}` : wordFor(run.status)),
              ),
              ...spentBy(run),
              ...(run.result ? [el('p', 'result', run.result)] : []),
            ),
          ),
        )
      : el('p', '', 'No finished tasks in this session yet.'),
  )
  if (isFocused) shut.focus({ preventScroll: true })
}

let isMini = false
/** The height the mini window was last given. */
let miniHeight = 0

function miniSession({ name, state, needsYou, agents }) {
  const who = (tag, title, said, asks) => el(tag, asks ? 'row needs-you' : 'row', el('span', 'name', title), el('span', 'state', said))
  return el(
    'section',
    '',
    who('h2', name, state, needsYou),
    ...(agents.length ? [el('ul', '', ...agents.map(one => who('li', one.name, one.state, one.needsYou)))] : []),
  )
}

function miniLimit({ name, percent, note }) {
  const bar = barOf()
  setBar(bar, percent)
  return el('div', 'limit', el('p', 'row', el('span', 'name', name), el('span', 'note', note), el('span', '', percentOf(percent))), bar)
}

/** As tall as what it shows, or as the settings while they are open. */
async function sizeMini() {
  let height = $('#mini-view').offsetHeight
  if (panel.matches(':popover-open')) height = Math.max(height, panel.offsetTop + panel.scrollHeight + 10)
  // Not while switching, when the window may be the full one already.
  if (!isMini || isSwitching || height === miniHeight) return
  miniHeight = height
  // Not sized while minimized: asked again at the next look.
  if (!(await invoke('mini_height', { height }))) miniHeight = 0
}

function drawMini() {
  const root = $('#mini-view')
  const now = Date.now()
  const notice = $('#notice').textContent
  const shown = miniOf(sessions, now)
  // With no session open there is nothing running either, but a failed read is told.
  setText(root.querySelector('.notice'), notice.startsWith('Could not') ? notice : shown.length ? '' : 'Nothing is running')
  const limits = sessions.length ? metersOf(sessions[0], sessions, now) : []
  const key = JSON.stringify([shown, limits])
  if (root.dataset.key !== key) {
    root.dataset.key = key
    root.querySelector('main').replaceChildren(...shown.map(miniSession))
    root.querySelector('.limits').replaceChildren(...limits.map(miniLimit))
  }
  sizeMini().catch(console.error)
  // Looked up as it goes, as it may be moved and then closed.
  if (!isSwitching) invoke('mini_at').then(keepMiniPlace).catch(console.error)
}

/** Where each window was, also for after the app was closed. */
const fullPlace = () => JSON.parse(localStorage.getItem('fullPlace'))
const miniPlace = () => JSON.parse(localStorage.getItem('miniPlace'))
const keepMiniPlace = at => at && localStorage.setItem('miniPlace', JSON.stringify(at))

/** Which of the two is on the page. The buttons go with it. */
function showMini(on) {
  isMini = on
  miniHeight = 0
  $('#mini').setAttribute('aria-pressed', on)
  $(on ? '#mini-view .buttons' : 'header').append($('#pin'), $('#mini'), $('#settings'))
  $('#app').hidden = on
  $('#mini-view').hidden = !on
  document.documentElement.classList.toggle('is-mini', on)
}

let isSwitching = false

/** `isKept`: it was small when last closed, so the place kept then is still the full one. */
async function setMini(on, isKept = false) {
  if (isSwitching) return
  isSwitching = true
  try {
    if (on) {
      // Before the window shrinks, so that the map is never fitted to it.
      opened = null
      drawDetail()
      showMini(true)
      try {
        // With none of its own yet it goes where the full window is, or was before the app was closed.
        const place = await invoke('enter_mini', { at: miniPlace() ?? (isKept ? fullPlace() : null) })
        if (!isKept || !fullPlace()) localStorage.setItem('fullPlace', JSON.stringify(place))
      } catch (error) {
        showMini(false)
        throw error
      }
    } else {
      keepMiniPlace(await invoke('leave_mini', { place: fullPlace() }))
      // The page learns of its new size a moment later; until then the map stays hidden.
      await new Promise(resolve => setTimeout(resolve, 250))
      showMini(false)
    }
    localStorage.setItem('mini', on)
    $('#mini').focus({ preventScroll: true })
  } catch (error) {
    console.error(error)
  } finally {
    isSwitching = false
    draw()
  }
}

function draw() {
  if (isMini) return drawMini()
  if (!sessions.some(one => one.sessionId === chosen)) {
    chosen = (sessions.find(one => one.isBusy) ?? sessions[0])?.sessionId ?? ''
    opened = null
  }
  const session = sessions.find(one => one.sessionId === chosen)
  drawTabs()
  $('#map').hidden = !session
  $('#meters').hidden = !session

  const groups = session ? groupsOf(session, Date.now()) : []
  const agents = groups.flatMap(group => group.agents)
  if (session) {
    const claude = $('#claude')
    const { state, action } = claudeOf(session)
    setText(claude.querySelector('.state'), state)
    setText(claude.querySelector('.model'), engineName(session))
    setText(claude.querySelector('.task'), session.task || 'Waiting for your next message')
    claude.querySelector('.task').title = session.task
    setText(claude.querySelector('.action'), action)
    if (claude.querySelector('.action').title !== action) claude.querySelector('.action').title = action
    const share = claudeShare(session)
    setText(claude.querySelector('.used'), share > 0 ? `${percentOf(share)} of usage` : '')
    claude.querySelector('.used').title = SHARE
    drawContext(contextOf(session))
    drawMeters(metersOf(session, sessions, Date.now()))
  }
  agents.forEach(drawBox)
  // What the size of anything hangs on; the running times are left out.
  const isCalm = sessions.every(one => groupsOf(one, Date.now()).flatMap(group => group.agents).filter(agent => agent.isOnline).length <= SPARE)
  const shown = [
    $('#notice').textContent,
    sessions.map(one => [tabName(one), claudeOf(one).state]),
    $('#meters .limits').children.length,
    groups.map(group => [group.line, group.agents.map(one => [one.id, one.isOnline])]),
  ]
  fit(groups, boxes, shown, isCalm)
  drawLines(groups, zoom)
  drawDetail(agents.find(agent => agent.id === opened))
}

/** One session that makes no sense does not hide the others. */
function read(raw) {
  try {
    return [sessionFrom(raw)]
  } catch (error) {
    console.error(error)
    return []
  }
}

/** How each session looked last, to tell what changed. */
let look = new Map()

const isWanted = kind => localStorage.getItem(`notify-${kind}`) !== 'false'

function tell() {
  const told = alertsOf(look, sessions, Date.now())
  look = told.look
  for (const { kind, title, body } of told.events) {
    if (isWanted(kind)) invoke('notify', { title, body }).catch(console.error)
  }
}

let isReading = false

async function refresh() {
  if (isReading) return
  isReading = true
  let notice = ''
  try {
    sessions = (await invoke('sessions')).flatMap(read)
    tell()
    if (sessions.length === 0) notice = 'No Claude session is open. Start one and its map appears here.'
  } catch (error) {
    notice = `Could not read the sessions: ${error}`
  }
  setText($('#notice'), notice)
  try {
    draw()
  } finally {
    isReading = false
  }
}

async function pin(on) {
  await invoke('pin', { on })
  $('#pin').setAttribute('aria-pressed', on)
  localStorage.setItem('pinned', on)
}

const panel = $('#settings-panel')

const startup = $('#autostart')

/** Shows what Windows has, not what was asked for. */
async function showAutostart(failed = '') {
  let error = failed
  try {
    startup.checked = await invoke('autostart')
  } catch (cause) {
    error ||= `Could not read the setting: ${cause}`
  }
  setText($('#autostart-error'), error)
}

async function setAutostart() {
  let error = ''
  try {
    await invoke('set_autostart', { on: startup.checked })
  } catch (cause) {
    error = `Could not change the setting: ${cause}`
  }
  await showAutostart(error)
}

function placePanel() {
  const top = Math.max(8, $('#settings').getBoundingClientRect().bottom + 6)
  panel.style.top = `${top}px`
  panel.style.maxHeight = `${innerHeight - top - 8}px`
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')
/** Light or dark as picked here, which ui/theme.js has already checked and put on; '' follows Windows. */
const pickedTheme = () => document.documentElement.style.colorScheme

function showTheme() {
  const theme = pickedTheme() || (systemDark.matches ? 'dark' : 'light')
  $(`input[name="theme"][value="${theme}"]`).checked = true
}

/** The title bar is drawn by Windows, so it is told apart from the page. */
function themeTitleBar() {
  invoke('title_theme', { theme: pickedTheme() }).catch(console.error)
}

// On click, not change: picking the option Windows already has in effect counts too.
for (const input of document.querySelectorAll('input[name="theme"]')) {
  input.onclick = () => {
    document.documentElement.style.colorScheme = input.value
    localStorage.setItem('theme', input.value)
    themeTitleBar()
  }
}
function paletteChoice(id, name) {
  const input = el('input')
  input.type = 'radio'
  input.name = 'palette'
  input.checked = id === (document.documentElement.dataset.theme ?? 'default')
  input.onchange = () => {
    if (id === 'default') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = id
    localStorage.setItem('palette', id)
  }
  const swatch = el('span', 'swatch', el('i'), el('i'), el('i'))
  swatch.dataset.theme = id
  swatch.setAttribute('aria-hidden', 'true')
  return el('label', '', input, swatch, name)
}

$('#settings-panel .themes').append(
  ...Object.entries({ default: 'Default', ...window.themes }).map(([id, name]) => paletteChoice(id, name)),
)

systemDark.addEventListener('change', showTheme)
showTheme()
if (pickedTheme()) themeTitleBar()

for (const input of document.querySelectorAll('#notifications input')) {
  input.checked = isWanted(input.value)
  input.onchange = () => localStorage.setItem(`notify-${input.value}`, input.checked)
}

$('#mini').onclick = () => setMini(!isMini)
panel.addEventListener('toggle', () => isMini && sizeMini().catch(console.error))
$('#pin').onclick = () => pin($('#pin').getAttribute('aria-pressed') !== 'true')
if (localStorage.getItem('pinned') === 'true') pin(true)
panel.addEventListener('beforetoggle', event => {
  placePanel()
  // Task Manager can change it meanwhile.
  if (event.newState === 'open') showAutostart()
})
startup.onchange = setAutostart
addEventListener('resize', () => {
  draw()
  placePanel()
})
addEventListener('keydown', event => {
  // While the settings are open, Escape is theirs alone.
  if (event.key === 'Escape' && opened !== null && !panel.matches(':popover-open')) close()
})
const clock = new Channel()
clock.onmessage = refresh
invoke('ticks', { channel: clock })
if (localStorage.getItem('mini') === 'true') setMini(true, true)
refresh()
