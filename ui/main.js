import { alertsOf } from './alerts.js'
import { drawConnect, emptyNotice, heardSession, look as lookAtClaude } from './connect.js'
import { dayOf, emptyHistory, record, summaryOf } from './history.js'
import { fit, FOLD, SPARE, toggleFold, zoom } from './layout.js'
import { drawLines, pace } from './lines.js'
import {
  claudeOf,
  claudeShare,
  contextOf,
  duration,
  engineName,
  groupsOf,
  metersOf,
  miniOf,
  needsOf,
  noteWaits,
  percentOf,
  sessionFrom,
  settlePlugins,
  tabName,
  tokensOf,
  wordFor,
} from './model.js'
import { initPalettes } from './palettes.js'
import { drawAgents } from './plugins.js'
import { escapeOf, initSettings } from './settings.js'
import { words } from './system.js'
import { initUpdates } from './update.js'

const { invoke, Channel } = window.__TAURI__.core
const $ = selector => document.querySelector(selector)

let sessions = []
let chosen = ''
const calm = matchMedia('(prefers-reduced-motion: reduce)')
/** When each wait for the person was first seen, for sessions whose mod tells no time. Not kept on disk. */
let waitsSeen = new Map()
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
  const page = document.documentElement
  const scrolled = page.scrollTop
  let focused
  const key = JSON.stringify(sessions.map(one => [one.sessionId, tabName(one)]))
  if (nav.dataset.key !== key) {
    nav.dataset.key = key
    focused = nav.contains(document.activeElement) ? document.activeElement.dataset.id : undefined
    nav.replaceChildren(
      ...sessions.map(session => {
        const { sessionId } = session
        const name = tabName(session)
        const tab = el('button', '', el('span', 'tab-name', name), el('span'))
        tab.title = name
        tab.dataset.id = sessionId
        tab.onclick = () => {
          const isOther = chosen !== sessionId
          chosen = sessionId
          opened = null
          draw()
          // The same map with other agents, so ui/style.css does not see it appear.
          if (isOther && !calm.matches) $('#map').animate({ opacity: [0, 1] }, { duration: 150, easing: 'ease-out' })
        }
        return tab
      }),
    )
    // Up to this many, all are shown whatever rows they take.
    nav.classList.toggle('is-many', sessions.length > 8)
  }
  for (const tab of nav.children) {
    const session = sessions.find(one => one.sessionId === tab.dataset.id)
    setText(tab.lastChild, claudeOf(session).state)
    if (session.sessionId !== chosen) tab.removeAttribute('aria-current')
    else if (!tab.hasAttribute('aria-current')) {
      tab.setAttribute('aria-current', 'true')
      // Among a crowd it may be out of sight.
      tab.scrollIntoView({ block: 'nearest' })
    }
  }
  // After the current one, so that the focused is the one in sight.
  const again = focused && [...nav.children].find(tab => tab.dataset.id === focused)
  if (again) {
    again.focus({ preventScroll: true })
    again.scrollIntoView({ block: 'nearest' })
  }
  // Scrolling into view is for the tabs' rows, and would take a map that scrolls to its top.
  if (page.scrollTop !== scrolled) page.scrollTop = scrolled
}

/** Stands for the agents folded away; ui/layout.js says how many, and places it. */
const more = el('button', 'more')
more.onclick = () => {
  toggleFold()
  draw()
}
boxes.set(FOLD, more)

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
  const who = (tag, title, said, asks) => {
    // Cut where long, and then told whole by the tooltip.
    const name = el('span', 'name', title)
    name.title = title
    return el(tag, asks ? 'row needs-you' : 'row', name, el('span', 'state', said))
  }
  return el(
    'section',
    '',
    who('h2', name, state, needsYou),
    ...(agents.length ? [el('ul', '', ...agents.map(one => who('li', one.name, one.state, one.needsYou)))] : []),
  )
}

/** Whether the mini view lists only what waits for the person. */
let isNeedsOnly = localStorage.getItem('needsMe') === 'true'

function miniNeed({ name, project, time, wants }) {
  const who = el('span', 'name', `${name} · ${project}`)
  who.title = who.textContent
  const what = el('p', 'wants', wants)
  what.title = wants
  return el('section', 'need', el('h2', 'row', who, ...(time ? [el('span', 'state', time)] : [])), what)
}

function miniLimit({ name, percent, note }) {
  const bar = barOf()
  setBar(bar, percent)
  return el('div', 'limit', el('p', 'row', el('span', 'name', name), el('span', 'note', note), el('span', '', percentOf(percent))), bar)
}

/** As tall as what it shows, which is the settings while they are open. */
async function sizeMini() {
  const height = settings.isOpen() ? settings.height() : $('#mini-view').offsetHeight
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
  const shown = isNeedsOnly ? needsOf(sessions, now, waitsSeen) : miniOf(sessions, now)
  const none = isNeedsOnly ? 'Nothing needs you' : 'Nothing is running'
  // With no session open there is nothing running either, but a failed read is told.
  setText(root.querySelector('.notice'), notice.startsWith('Could not') ? notice : shown.length ? '' : none)
  // Left out of the short list, to keep it as small as can be.
  const limits = sessions.length && !isNeedsOnly ? metersOf(sessions[0], sessions, now) : []
  const key = JSON.stringify([isNeedsOnly, shown, limits])
  if (root.dataset.key !== key) {
    root.dataset.key = key
    root.querySelector('main').replaceChildren(...shown.map(isNeedsOnly ? miniNeed : miniSession))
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
  $(on ? '#mini-view .buttons' : 'header').append($('#pin'), $('#mini'), $('#usage'), $('#settings'))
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
  if (isMini) {
    pace()
    return drawMini()
  }
  // The map is not on the page, so nothing of it can be measured: it is drawn anew on the way back.
  if (settings.isOpen()) return pace()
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
    claude.querySelector('.partial').hidden = !session.failed
    setText(claude.querySelector('.action'), action)
    if (claude.querySelector('.action').title !== action) claude.querySelector('.action').title = action
    const share = claudeShare(session)
    setText(claude.querySelector('.used'), share > 0 ? `${percentOf(share)} of usage` : '')
    claude.querySelector('.used').title = SHARE
    drawContext(contextOf(session))
    drawMeters(metersOf(session, sessions, Date.now()))
  }
  agents.forEach(drawBox)
  const isCalm = sessions.every(one => groupsOf(one, Date.now()).flatMap(group => group.agents).filter(agent => agent.isOnline).length <= SPARE)
  // What the size of anything hangs on; the running times are left out.
  const notice = $('#notice').textContent
  const failed = Boolean(session?.failed)
  const shown = [
    notice,
    failed,
    sessions.map(one => [tabName(one), claudeOf(one).state]),
    $('#meters .limits').children.length,
    groups.map(group => [group.line, group.agents.map(one => [one.id, one.isOnline])]),
  ]
  // A fold made for what stands above the map goes as that does. Not the tabs' states, which come and go.
  fit(groups, boxes, shown, isCalm, [chosen, notice, failed, sessions.map(tabName)])
  drawLines(groups, zoom)
  drawDetail(agents.find(agent => agent.id === opened))
}

/** One session that makes no sense does not hide the others: what a drawing needs of it is tried here. */
function read(raw) {
  try {
    const session = sessionFrom(raw)
    tabName(session)
    claudeOf(session)
    contextOf(session)
    groupsOf(session, Date.now())
    return [session]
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

/** Not there until loaded: nothing is counted before, and none written over one that could not be read. */
let history
let historyError = ''
let isDeleting = false

const keepHistory = () => invoke('history_keep', { text: JSON.stringify(history) }).catch(console.error)

async function loadHistory() {
  try {
    const text = await invoke('history_load')
    history = text ? JSON.parse(text) : emptyHistory(Date.now())
    // A history there already says an earlier version ran here.
    settlePlugins(Boolean(text))
    // Kept at once, so that the counting begins now also where nothing happens before it is closed.
    if (!text) await keepHistory()
  } catch (error) {
    historyError = `Could not read the history: ${error}`
    console.error(error)
  }
}

function count() {
  if (!history || isDeleting) return
  const next = record(history, sessions, Date.now())
  if (next === history) return
  history = next
  keepHistory()
}

const historyPanel = $('#history')

const dayName = day => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
}

const PARTS_OF_A_DAY = [['unknown', 'Not known'], ['claude', 'Claude'], ['agents', 'Agents']]

function dayColumn({ day, ...used }, most) {
  const total = used.claude + used.agents + used.unknown
  const parts = PARTS_OF_A_DAY.filter(([kind]) => used[kind] > 0)
  const said = total > 0 ? [...parts].reverse().map(([kind, name]) => `${name} ${percentOf((used[kind] / total) * 100)}`).join(', ') : 'nothing'
  const column = el('div', 'day')
  column.setAttribute('role', 'img')
  column.title = `${dayName(day)}: ${said}`
  column.setAttribute('aria-label', column.title)
  if (total > 0) {
    const stack = el(
      'div',
      'stack',
      ...parts.map(([kind]) => {
        const part = el('span', kind)
        part.style.flexGrow = used[kind] / total
        return part
      }),
    )
    stack.style.height = `${(total / most) * 100}%`
    column.append(stack)
  }
  return column
}

function whoRow({ name, kind, share, tokens }) {
  const bar = barOf()
  // A share is no limit: a high one is no warning.
  bar.firstChild.style.width = `${Math.min(100, share)}%`
  // Only agents' tokens are known.
  const spent = kind === 'agents' && tokens > 0 ? `${tokensOf(tokens)} tokens` : ''
  const line = el('p', '', el('span', 'name', name), el('span', 'tokens', spent), el('span', 'share', percentOf(share)))
  return el('li', kind, line, bar)
}

/** The projects to pick from, kept as they are while the same, so that an open list does not close. */
function drawProjects(select, projects) {
  // There is nothing to pick between where there is one.
  select.hidden = projects.length < 2
  const key = JSON.stringify(projects)
  if (select.dataset.key === key) return
  select.dataset.key = key
  const chosen = select.value
  // The options alone: beside them is the button that is styled, where the browser can.
  for (const option of [...select.options]) option.remove()
  select.append(...[['', 'All projects'], ...projects.map(name => [name, name])].map(([value, name]) => {
    const option = new Option('', value)
    option.title = name
    option.append(el('span', '', name))
    return option
  }))
  select.value = projects.length > 1 && projects.includes(chosen) ? chosen : ''
}

function drawHistory() {
  const select = historyPanel.querySelector('select')
  const period = Number(historyPanel.querySelector('input[name="period"]:checked').value)
  const summary = history && summaryOf(history, { period, project: select.value }, Date.now())
  const empty = historyError || (!summary || summary.isEmpty ? 'Nothing recorded yet. Usage is counted from now on, while Agent Map is open.' : '')
  setText(historyPanel.querySelector('.empty'), empty)
  historyPanel.querySelector('.some').hidden = empty !== ''
  if (empty) return
  drawProjects(select, summary.projects)
  const { total, agentShare, bars, who, since } = summary
  setText(historyPanel.querySelector('.headline'), total > 0 ? `Your agents did ${percentOf(agentShare)} of the usage` : 'Nothing recorded in this period.')

  // One day says no more than the list below does.
  const isOneDay = bars.length < 2
  const chart = historyPanel.querySelector('.by-day')
  chart.hidden = isOneDay || total === 0
  // Not said of a day yet to come, as after the clock was set back.
  const counted = isOneDay && period > 1 && since <= Date.now() ? ` Counted since ${dayName(dayOf(since))}.` : ''
  setText(historyPanel.querySelector('.note'), `Shares are by estimated price.${counted}`)
  const key = JSON.stringify([bars, who])
  if (historyPanel.dataset.key === key) return
  historyPanel.dataset.key = key
  const most = Math.max(...bars.map(bar => bar.claude + bar.agents + bar.unknown))
  chart.style.setProperty('--days', bars.length)
  chart.querySelector('.chart').replaceChildren(...bars.map(bar => dayColumn(bar, most)))
  const [first, last] = chart.querySelector('.ends').children
  setText(first, dayName(bars[0].day))
  setText(last, dayName(bars.at(-1).day))
  const legend = PARTS_OF_A_DAY.filter(([kind]) => bars.some(bar => bar[kind] > 0)).reverse()
  chart.querySelector('figcaption').replaceChildren(...legend.map(([kind, name]) => el('span', kind, el('i'), name)))
  historyPanel.querySelector('.who').replaceChildren(...who.map(whoRow))
}

function showHistory() {
  drawHistory()
  historyPanel.showModal()
}

function askDelete(isAsked) {
  $('#delete').hidden = isAsked
  $('#delete-confirm').hidden = !isAsked
}

async function deleteData() {
  isDeleting = true
  let error = ''
  let isRefused = false
  try {
    await invoke('delete_data')
  } catch (cause) {
    isRefused = cause?.refused === true
    error = `${isRefused ? 'Nothing was deleted' : 'Could not delete it all'}: ${cause?.message ?? cause}`
  }
  // Where nothing was touched, the history stays as it is.
  if (isRefused) {
    isDeleting = false
    setText($('#delete-error'), error)
    askDelete(false)
    $('#delete').focus()
    return
  }
  // Also after a failure, so that what was to go does not come back. Begun anew from what the sessions
  // have used by now, which is then never counted.
  history = record(emptyHistory(Date.now()), sessions, Date.now())
  historyError = ''
  await keepHistory()
  isDeleting = false
  setText($('#delete-error'), error)
  askDelete(false)
  $('#delete').focus()
}

let isReading = false

async function refresh() {
  if (isReading) return
  isReading = true
  let notice = ''
  try {
    sessions = (await invoke('sessions')).flatMap(read)
    // At every look, whatever shows, so that the time so far is true when it is asked for.
    waitsSeen = noteWaits(waitsSeen, sessions, Date.now())
    tell()
    try {
      count()
    } catch (error) {
      console.error(error)
    }
    if (sessions.length === 0) notice = emptyNotice()
    else heardSession()
  } catch (error) {
    notice = `Could not read the sessions: ${error}`
  }
  setText($('#notice'), notice)
  drawConnect(sessions.length === 0 && !notice.startsWith('Could not'))
  try {
    draw()
    if (historyPanel.open) drawHistory()
  } finally {
    isReading = false
  }
}

async function pin(on) {
  await invoke('pin', { on })
  $('#pin').setAttribute('aria-pressed', on)
  localStorage.setItem('pinned', on)
}

const settings = initSettings(() => {
  // A question left on another tab is not there to be answered.
  askDelete(false)
  if (isMini) sizeMini().catch(console.error)
})
/** How far the map was scrolled when the settings took its place. */
let mapScroll = 0

const startup = $('#autostart')
$('#autostart-words').textContent = words.autostart

/** Shows what the system has, not what was asked for. */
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
initPalettes()

systemDark.addEventListener('change', showTheme)
showTheme()
if (pickedTheme()) themeTitleBar()

for (const input of document.querySelectorAll('#notifications input')) {
  input.checked = isWanted(input.value)
  input.onchange = () => localStorage.setItem(`notify-${input.value}`, input.checked)
}

initUpdates(window.__TAURI__.core)
$('#usage').onclick = showHistory
$('#history-close').onclick = () => historyPanel.close()
// Also where the button was not focused to begin with.
historyPanel.onclose = () => $('#usage').focus()
for (const input of historyPanel.querySelectorAll('input, select')) input.onchange = drawHistory
$('#delete').onclick = () => {
  askDelete(true)
  setText($('#delete-error'), '')
  $('#delete-no').focus()
}
$('#delete-no').onclick = () => {
  askDelete(false)
  $('#delete').focus()
}
$('#delete-yes').onclick = deleteData
$('#mini').onclick = () => setMini(!isMini)
$('#needs').setAttribute('aria-pressed', isNeedsOnly)
$('#needs').onclick = () => {
  isNeedsOnly = !isNeedsOnly
  $('#needs').setAttribute('aria-pressed', isNeedsOnly)
  localStorage.setItem('needsMe', isNeedsOnly)
  drawMini()
}
$('#pin').onclick = () => pin($('#pin').getAttribute('aria-pressed') !== 'true')
if (localStorage.getItem('pinned') === 'true') pin(true)
/** The map, or the mini view, gives its place to the settings, and takes it back. */
function swapPage(isOn) {
  $('#app').hidden = isOn || isMini
  $('#mini-view').hidden = isOn || !isMini
  if (isOn) $('#detail').hidden = true
  document.documentElement.classList.toggle('is-settings', isOn)
}

/** Details of an agent left out in the settings do not come back with it. */
function shutLeftOut(isGone) {
  const session = sessions.find(one => one.sessionId === chosen)
  if (opened !== null && session && isGone(opened, session, Date.now())) opened = null
}

function openSettings() {
  // Not while the window is changing to the other view.
  if (isSwitching) return
  mapScroll = document.documentElement.scrollTop
  drawAgents({ onList: draw, onUntick: shutLeftOut })
  swapPage(true)
  settings.open()
  pace()
  // Task Manager can change it meanwhile.
  showAutostart()
  lookAtClaude()
}

function closeSettings() {
  // A question left open is not answered by a click the next time.
  askDelete(false)
  settings.close()
  swapPage(false)
  draw()
  document.documentElement.scrollTop = mapScroll
  $('#settings').focus({ preventScroll: true })
}

$('#settings').onclick = openSettings
$('#settings-back').onclick = closeSettings
startup.onchange = setAutostart
addEventListener('resize', draw)
addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const does = escapeOf({
    isSettings: settings.isOpen(),
    isAsking: !$('#delete-confirm').hidden,
    isHistory: historyPanel.open,
    hasDetail: opened !== null,
  })
  if (does === null) return
  event.preventDefault()
  if (does === 'close-detail') return close()
  if (does === 'map') return closeSettings()
  askDelete(false)
  $('#delete').focus()
})
await loadHistory()
const clock = new Channel()
clock.onmessage = isMinimized => {
  document.documentElement.classList.toggle('is-away', isMinimized)
  refresh()
}
invoke('ticks', { channel: clock })
if (localStorage.getItem('mini') === 'true') setMini(true, true)
refresh()
