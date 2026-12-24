// Turns what a session shares into what the map shows.

import { cleanSession, rosterEntries } from './clean.js'

const DONE_FOR = 20_000

// Which plugins' agents are left out, running or not, is picked in the settings (ui/plugins.js). Those
// that versions before the choice left out stay so where one of them had run here.
const EARLIER = ['claude-security', 'pr-review-toolkit', 'feature-dev']
const HIDDEN = 'hiddenPlugins'

const isText = value => typeof value === 'string'

/** The choice as saved; null with none, or with what is no list of names. */
function savedHidden() {
  try {
    const saved = JSON.parse(localStorage.getItem(HIDDEN))
    return Array.isArray(saved) && saved.every(isText) ? saved : null
  } catch {
    return null
  }
}

/** '' for an agent of no plugin. */
const pluginOf = name => name.slice(0, Math.max(0, name.indexOf(':')))
export const isShown = name => !hidden.has(pluginOf(name))

/** The plugins whose agents have been offered. */
export const offeredPlugins = () => [...offered].sort((a, b) => a.localeCompare(b))

function noteOffered(names) {
  const added = names.map(pluginOf).filter(plugin => plugin && !offered.has(plugin))
  if (added.length === 0) return
  for (const plugin of added) offered.add(plugin)
  localStorage.setItem('plugins', JSON.stringify([...offered]))
}

export function setShown(plugin, on) {
  if (on) hidden.delete(plugin)
  else hidden.add(plugin)
  localStorage.setItem(HIDDEN, JSON.stringify([...hidden]))
}

/** Once, before the first session is read: `ranBefore` says whether an earlier version has run here. */
export function settlePlugins(ranBefore) {
  if (savedHidden()) return
  // A damaged history reads as none; what the map has kept tells too.
  const isOld = ranBefore || ['roster', 'seen'].some(key => localStorage.getItem(key) !== null)
  hidden = new Set(isOld ? EARLIER : [])
  localStorage.setItem(HIDDEN, JSON.stringify([...hidden]))
}

const fileName = path => path.split(/[\\/]/).pop()

/** A tool call in a few words. */
function sayCall({ tool, detail }) {
  switch (tool) {
    case 'Read':
      return `Reading ${fileName(detail)}`
    case 'Edit':
    case 'NotebookEdit':
      return `Editing ${fileName(detail)}`
    case 'Write':
      return `Writing ${fileName(detail)}`
    case 'Bash':
    case 'PowerShell':
      return detail || 'Running a command'
    case 'Grep':
    case 'Glob':
      return 'Searching the code'
    case 'WebSearch':
      return 'Searching the web'
    case 'WebFetch':
      return 'Reading a web page'
    case 'Agent':
      return `Starting agent: ${detail}`
    default:
      return `Using ${tool.replace(/^mcp__.*__/, '').replaceAll('_', ' ')}`
  }
}

/** What was kept from before, or the fallback where that cannot be used. */
function kept(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key))
    return value && Array.isArray(value) === Array.isArray(fallback) && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

// Left out until it is settled.
let hidden = new Set(savedHidden() ?? EARLIER)
const offered = new Set(kept('plugins', []).filter(isText))
noteOffered(rosterEntries(kept('roster', [])).map(one => one.name))

/** The map's lists. Those left out in the settings are only not drawn: their agents still count. */
export const LISTS = [
  { line: 'yours', title: 'Your agents' },
  { line: 'built-in', title: 'Built into Claude' },
  { line: 'other', title: 'Other agents' },
]
const HIDDEN_LISTS = 'hiddenLists'
const hiddenLists = new Set(kept(HIDDEN_LISTS, []).filter(line => LISTS.some(list => list.line === line)))
export const isListShown = line => !hiddenLists.has(line)
/** The choice in one string, for what must tell one choice from another. */
export const listChoice = () => [...hiddenLists].sort().join()

export function setListShown(line, on) {
  if (on) hiddenLists.delete(line)
  else hiddenLists.add(line)
  localStorage.setItem(HIDDEN_LISTS, JSON.stringify([...hiddenLists]))
}

/** The agents seen last, for a session that lists none before its first message. */
function rosterOf(own) {
  if (own.length === 0) return rosterEntries(kept('roster', []))
  localStorage.setItem('roster', JSON.stringify(own))
  return own
}

/** The model and effort an agent ran on last, in any session: Claude Code tells only once it runs. */
const seen = Object.fromEntries(Object.entries(kept('seen', {})).filter(([, one]) => typeof one?.model === 'string'))

function remember(runs) {
  const before = JSON.stringify(seen)
  for (const { kind, model, effort, startTime } of runs) {
    // An earlier version of the mod told no effort, which is not the same as none.
    if (model && effort !== undefined && startTime >= (seen[kind]?.at ?? 0)) seen[kind] = { model, effort, at: startTime }
  }
  if (JSON.stringify(seen) !== before) localStorage.setItem('seen', JSON.stringify(seen))
}

/** A session tells of its agents only as it offers them, so the agent files say which came or went since. */
function withFiles(roster, files = {}) {
  const names = new Set(roster.map(one => one.name))
  const added = Object.entries(files)
    // Claude Code takes no agent without a description.
    .filter(([name, { description }]) => description && !names.has(name))
    .map(([name, { description }]) => ({ name, source: 'userSettings', description }))
  const hasFiles = Object.keys(files).length > 0
  return [...roster.filter(one => one.source !== 'userSettings' || !hasFiles || files[one.name]), ...added]
}

/** 'Sonnet 5.6 high': what it runs on now, else what its file sets, else what it ran on last. */
function engineOf(name, lead, session) {
  if (lead?.model) return engineName(lead)
  const last = seen[name]
  const set = session.settings?.[name]
  if (!set) return engineName(last)
  const model = set.model || session.model
  // The one seen says more than a family's name alone, and whether it takes an effort at all.
  return last?.model.includes(model)
    ? engineName({ model: last.model, effort: last.effort && (set.effort || session.effort || last.effort) })
    : engineName({ model, effort: set.effort || session.effort })
}

export const engineName = ({ model = '', effort = '' } = {}) => [modelName(model), effort].filter(Boolean).join(' ')

const ACTIVE = new Set(['pending', 'running', 'waiting', 'idle'])
const WORDS = {
  pending: 'Starting',
  running: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  completed: 'Done',
  failed: 'Failed',
  killed: 'Stopped',
}

const isActive = run => ACTIVE.has(run.status)
// A teammate between turns stays, but nothing waits for it.
const isWaitedFor = run => isActive(run) && run.status !== 'idle'

export const wordFor = status => WORDS[status] ?? status

/** A session started with no folder chosen gets a temporary one from the desktop app, named scratch-<date>-<id>. */
export function folderName(path) {
  if (/[\\/]scratch-workspaces[\\/].*[\\/]scratch-[^\\/]+[\\/]?$/.test(path)) return 'No folder'
  return path.split(/[\\/]/).filter(Boolean).pop() || 'Session'
}

/**
 * A tab's name: the session's own from the desktop app's sidebar where it is told, which is only where the
 * folder's name does not tell the open sessions apart (src-tauri/src/sessions.rs). Else the folder's.
 */
export const tabName = ({ cwd, title }) => title?.trim() || folderName(cwd)

/** What its usage counts to: the folder's name, or where there is no folder the session's own. */
export function projectName({ cwd, title }) {
  // Never told, where the mod could not ask for it.
  if (!cwd) return 'Not known'
  const folder = folderName(cwd)
  return folder === 'No folder' ? title?.trim() || folder : folder
}

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const two = n => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

/** 'claude-opus-5-6' as 'Opus 5.6'; another form of id as it is. */
function modelName(id) {
  // An agent's settings may name the family alone.
  if (/^[a-z]+$/.test(id)) return `${id[0].toUpperCase()}${id.slice(1)}`
  const [, family, version] = /^claude-([a-z]+)-(\d+(?:-\d)?)(?!\d)/.exec(id) ?? []
  return family ? `${family[0].toUpperCase()}${family.slice(1)} ${version.replace('-', '.')}` : id
}

/** Makes the mod's bare facts into a session. */
export function sessionFrom(raw) {
  const { agents, roster, results, ...facts } = cleanSession(raw)
  const runs = Object.values(agents)
  remember(runs)
  noteOffered([...rosterEntries(roster).map(one => one.name), ...runs.map(run => run.kind)])
  const session = {
    ...facts,
    // An older mod, which told no isPartial either, said false when it did not know.
    isBusy: facts.isPartial === undefined ? facts.isBusy || null : facts.isBusy,
    agents: runs.filter(run => isShown(run.kind)).map(run => ({ ...run, result: results[run.id] ?? '' })),
    roster: withFiles(rosterOf(roster), facts.settings)
      .filter(one => isShown(one.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
  // Counted from all of them, so work handed to an agent that is left out is still waited for.
  session.runs = runs
  return session
}

const NEEDS = {
  'permission prompt': 'Waiting for your approval',
  'input needed': 'Waiting for your answer',
  'dialog open': 'Waiting for you to close a dialog',
  'goal proposal': 'Waiting for you to approve a goal',
  'sandbox request': 'Waiting for you to allow access',
  'worker request': "Waiting for your approval of an agent's request",
}

export const nameOf = kind => kind.split(':').pop()

/** The agents, by name, that one ('' is Claude) has handed work to that is not done. */
const helpersOf = (id, runs) => runs.filter(run => isWaitedFor(run) && (run.parentId ?? '') === id)
const namesOf = runs => runs.map(run => nameOf(run.kind))

/** A description as the mod cuts it for a run's title. */
const titleOf = detail => [...detail.trim()].slice(0, 80).join('')

function waitingFor(names) {
  const each = [...new Set(names)]
  const last = each.pop()
  return {
    state: names.length > 1 ? `Waiting for ${names.length} agents` : names.length ? `Waiting for ${last}` : 'Waiting for an agent',
    action: names.length ? `Waiting for ${each.length ? `${each.join(', ')} and ` : ''}${last} to finish` : '',
    isWorking: false,
  }
}

/** What one that has the turn is doing: its tool calls, thought between them, or a wait for its agents. */
function doing(id, { calls, runs }) {
  const own = calls?.[id] ?? []
  // Beside another call, a wait for an agent is not all it does.
  if (own.length > 0 && own.every(call => call.tool === 'Agent')) {
    // The ones it holds for, told apart from those left in the background by their descriptions.
    const titles = new Set(own.filter(call => call.detail).map(call => titleOf(call.detail)))
    const helpers = helpersOf(id, runs)
    return waitingFor(namesOf(titles.size ? helpers.filter(run => titles.has(run.title)) : helpers))
  }
  return { state: 'Working', action: own.map(sayCall).join(', ') || (calls ? 'Thinking' : ''), isWorking: true }
}

/** Claude's own state, word for word what it is doing now. */
export function claudeOf(session) {
  const { isStale, isBusy, state, runs } = session
  if (isStale) return { state: 'Not responding', action: '', isWorking: false }
  if (state?.status === 'waiting') {
    return { state: 'Needs you', action: NEEDS[state.waitingFor] ?? 'Waiting for you', isWorking: false }
  }
  if (isBusy) return doing('', session)
  const helpers = helpersOf('', runs)
  if (helpers.length > 0) return waitingFor(namesOf(helpers))
  if (state?.status === 'busy') {
    // No turn heard of yet, and no agent to account for it: a turn from before the mod was loaded.
    if (isBusy === null && !runs.some(isWaitedFor)) return doing('', session)
    return { state: 'Waiting for background work', action: '', isWorking: false }
  }
  return { state: 'Ready', action: '', isWorking: false }
}

/** An agent's own state, word for word what it is doing now. */
function runOf(run, session, now) {
  if (session.isStale) return { state: 'Not responding', action: '', isWorking: false, isAsking: false }
  const time = duration(now - run.startTime)
  const helpers = namesOf(helpersOf(run.id, session.runs))
  const isAsking = run.id in session.asking
  const { state, action, isWorking } = isAsking
    ? { state: 'Needs you', action: 'Waiting for your approval', isWorking: false }
    : run.status === 'running'
      ? doing(run.id, session)
      : run.status === 'waiting' && helpers.length > 0
        ? waitingFor(helpers)
        : { state: wordFor(run.status), action: '', isWorking: run.status === 'pending' }
  return { state: `${state} ${time}`, action, isWorking, isAsking }
}

/** 950, 76k, 1.2M */
export const tokensOf = n =>
  n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1).replace('.0', '')}M`

export const percentOf = share => (share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`)

/** How much of the session's usage these runs are, by what each request is priced at. */
function shareOf(runs, session) {
  const total = session.usage.usd ?? 0
  const own = runs.reduce((sum, run) => sum + (run.used?.usd ?? 0), 0)
  return total > 0 ? Math.min(100, (own / total) * 100) : 0
}

/** The mod could not ask for the agents, so whose the usage is stays untold. */
export const isUntold = session => Boolean(session.failed?.includes('agent.list'))

/** What the known agents did not use; unknown where some were never seen. */
export const claudeShare = session =>
  !session.isPartial && !isUntold(session) && (session.usage.usd ?? 0) > 0 ? 100 - shareOf(session.runs, session) : 0

// The context's groups, as the desktop app has them. A kind not known goes with the first.
const PARTS = [
  { id: 'system', name: 'System', of: ['system_prompt', 'system_tools'] },
  { id: 'mcp', name: 'MCP', of: ['mcp_tools', 'mcp_instructions'] },
  { id: 'memory', name: 'Memory and agents', of: ['memory_files', 'custom_agents'] },
  { id: 'skills', name: 'Skills', of: ['skills'] },
  { id: 'messages', name: 'Messages', of: ['messages'] },
]

/** 950, 283.9K, 400K, 1M: as the desktop app writes them. */
function figure(n) {
  const short = (value, unit) => `${value.toFixed(1).replace('.0', '')}${unit}`
  return n < 1000 ? String(n) : n < 999_950 ? short(n / 1e3, 'K') : short(n / 1e6, 'M')
}

/** What fills the context and when it compacts. */
export function contextOf(session) {
  const { parts, total, max, source, isOn } = session.usage.breakdown ?? {}
  if (!max) {
    // An older mod tells the model's full window, not where this session compacts: no percentage of it.
    const { tokens } = session.usage.context ?? {}
    return { used: tokens === undefined ? 'No reading yet' : `${tokensOf(tokens)} tokens used`, compactAt: 'Not known', parts: [] }
  }
  const sums = PARTS.map(() => 0)
  for (const { id, tokens } of parts) sums[Math.max(0, PARTS.findIndex(part => part.of.includes(id)))] += tokens
  // Over the window the bar is full, and each part is its share of what is in it.
  const whole = Math.max(max, total, sums.reduce((all, one) => all + one, 0))
  return {
    percent: Math.round((total / max) * 100),
    used: `${figure(total)} / ${figure(max)}`,
    // A window someone chose is told bare.
    compactAt: !isOn ? 'Off' : source === 'settings' || source === 'env' ? figure(max) : `Auto (${figure(max)})`,
    parts: PARTS.map(({ id, name }, i) => ({
      id,
      name,
      share: (sums[i] / whole) * 100,
      note: `${name}: ${figure(sums[i])} tokens`,
    })).filter((_, i) => sums[i] > 0),
  }
}

/** The plan limits, for the meters. They are the account's, so any session's newest reading counts. */
export function metersOf(session, sessions, now) {
  const meters = []
  const readings = sessions.flatMap(one => one.usage.rateLimits ?? [])
  for (const [kind, name] of [['five_hour', '5-hour limit'], ['seven_day', 'Weekly limit'], ['spend_limit', 'Spend limit']]) {
    const live = readings.filter(one => one.kind === kind && !(Date.parse(one.resetsAt) <= now))
    // Within a window usage only grows, so of its readings the highest is the newest.
    const [last] = live.sort((a, b) => (Date.parse(b.resetsAt) || 0) - (Date.parse(a.resetsAt) || 0) || b.percentUsed - a.percentUsed)
    if (!last) continue
    const at = new Date(last.resetsAt)
    const isToday = at.toDateString() === new Date(now).toDateString()
    const time = { hour: 'numeric', minute: '2-digit', ...(isToday ? {} : { weekday: 'short' }) }
    const meter = { name, percent: last.percentUsed, note: last.resetsAt ? `resets ${at.toLocaleString([], time)}` : '' }
    if (kind === 'five_hour' && last.resetsAt) {
      // Counted up to the next second, so it reads 0:00 no sooner than the reset.
      Object.assign(meter, { isTimer: true, note: `resets in ${duration(Math.ceil((at - now) / 1000) * 1000)}` })
    }
    meters.push(meter)
  }
  return meters
}

/** `drawn` names the agents on the map. */
function agentOf({ name, description }, session, now, drawn) {
  const runs = session.agents.filter(run => run.kind === name)
  const active = runs
    .filter(isActive)
    .map(run => ({ ...run, now: runOf(run, session, now) }))
    .sort((a, b) => b.now.isAsking - a.now.isAsking || b.now.isWorking - a.now.isWorking || a.startTime - b.startTime)
  const [lead] = active
  // An unknown end is 0, so those come last.
  const past = runs.filter(run => !isActive(run)).sort((a, b) => b.endedAt - a.endedAt)
  const last = past[0]
  const isFresh = last !== undefined && last.endedAt > 0 && now - last.endedAt < DONE_FOR
  const tokens = runs.reduce((sum, run) => sum + (run.tokens ?? 0), 0)
  const share = shareOf(runs, session)
  // Work from one that is not on the map comes from Claude, as far as the map shows.
  const kindOf = id => {
    const kind = session.agents.find(one => one.id === id)?.kind
    return drawn.has(kind) ? kind : undefined
  }
  return {
    id: name,
    name: nameOf(name),
    about: description,
    model: engineOf(name, lead, session),
    isOnline: lead !== undefined,
    isAsking: Boolean(lead?.now.isAsking),
    isAtWork: active.some(isWaitedFor),
    isFailed: !lead && isFresh && last.status === 'failed',
    state: lead ? `${active.length > 1 ? `${active.length} at once, ` : ''}${lead.now.state}` : isFresh ? wordFor(last.status) : 'Offline',
    task: lead ? active.map(run => run.title).join('; ') : last ? `Last: ${last.title}` : '',
    action: lead ? lead.now.action : '',
    tokens: tokens ? `${tokensOf(tokens)} tokens` : '',
    share,
    context: lead?.window && lead.tokens ? Math.min(100, (lead.tokens / lead.window) * 100) : undefined,
    window: lead?.window,
    active,
    past,
    // One route from each that gave it work it has not finished (undefined is Claude), moving while it works on it.
    from: [...new Set(active.map(run => kindOf(run.parentId)))].map(kind => ({
      kind,
      isMoving: active.some(run => kindOf(run.parentId) === kind && run.now.isWorking),
    })),
  }
}

export function groupsOf(session, now) {
  const listed = new Set(session.roster.map(one => one.name))
  const extra = [...new Set(session.agents.map(run => run.kind))]
    .filter(kind => kind && !listed.has(kind))
    .sort()
    .map(name => ({ name, source: 'other', description: '' }))
  const all = [...session.roster, ...extra]
  const lineOf = one =>
    one.source === 'built-in' ? 'built-in' : one.source === 'plugin' || one.source === 'other' ? 'other' : 'yours'
  const lists = LISTS.filter(list => isListShown(list.line))
  const drawn = new Set(all.filter(one => isListShown(lineOf(one))).map(one => one.name))
  return lists
    .map(list => ({
      ...list,
      agents: all.filter(one => lineOf(one) === list.line).map(one => agentOf(one, session, now, drawn)),
    }))
    .filter(group => group.agents.length > 0)
}

/** Whether leaving out this list takes the agent `id` off the map. */
export const isOfList = (line, id, session, now) =>
  groupsOf(session, now).some(group => group.line === line && group.agents.some(agent => agent.id === id))

/** Whether leaving out this plugin takes the agent `id` off the map. */
export const isOfPlugin = (plugin, id) => pluginOf(id) === plugin

/** Whether an agent has done nothing in this session: none of its tasks runs or has ended. */
const isUnused = agent => agent.active.length === 0 && agent.past.length === 0

/**
 * The groups without the unused plugins' agents, which are folded away where the map gets too small to read,
 * and how many those are. Their group stays, for the row that stands for them.
 */
export function foldOf(groups) {
  let count = 0
  const rest = groups.map(group => {
    if (group.line !== 'other') return group
    const agents = group.agents.filter(agent => !isUnused(agent))
    count += group.agents.length - agents.length
    return { ...group, agents }
  })
  return { groups: rest, count }
}

/** The mini view's sessions: each with something going on, Claude's or an agent's, and its agents. */
export function miniOf(sessions, now) {
  return sessions
    .map(session => ({ session, state: claudeOf(session).state }))
    .map(one => ({ ...one, agents: groupsOf(one.session, now).flatMap(group => group.agents).filter(agent => agent.isOnline) }))
    // Claude can be ready while an agent it did not start itself still works, also one of a list left out.
    .filter(({ session, state }) => state !== 'Ready' || session.agents.some(run => run.kind && isWaitedFor(run)))
    .map(({ session, state, agents }) => ({
      id: session.sessionId,
      name: tabName(session),
      state,
      needsYou: state === 'Needs you',
      agents: agents.map(({ name, state, isAsking }) => ({ name, state, needsYou: isAsking })),
    }))
}

/** What an agent asks to do, in words, from the little that is saved of the call. */
function sayAsk({ tool, detail }) {
  const file = fileName(detail) || 'a file'
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return detail ? `Wants to run: ${detail}` : 'Wants to run a command'
    case 'Agent':
      return detail ? `Wants to start an agent: ${detail}` : 'Wants to start an agent'
    case 'Read':
      return `Wants to read ${file}`
    case 'Edit':
    case 'NotebookEdit':
      return `Wants to edit ${file}`
    case 'Write':
      return `Wants to write ${file}`
    case 'Grep':
    case 'Glob':
      return 'Wants to search the code'
    case 'WebSearch':
      return 'Wants to search the web'
    case 'WebFetch':
      return 'Wants to read a web page'
    default:
      return tool ? `Wants to use ${tool.replace(/^mcp__.*__/, '').replaceAll('_', ' ')}` : 'Waiting for your approval'
  }
}

/** '40s', '4m', '1h 5m' */
function waited(ms) {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** What Claude's own state says while an agent asks. */
const ECHOES = ['permission prompt', 'worker request']

/**
 * What in one session waits for the person. Each has the asks behind it: a key that tells one wait from
 * another, and since when, where that is told.
 */
function waitsOf(session) {
  const { asking, state, agents } = session
  const askOf = (id, since = asking[id].since) => ({ key: JSON.stringify([id, asking[id].tool, asking[id].detail]), since })
  const shown = agents.filter(run => Object.hasOwn(asking, run.id))
  const waits = shown.map(run => ({ name: nameOf(run.kind) || 'Agent', wants: sayAsk(asking[run.id]), asks: [askOf(run.id)] }))
  // One left out in the settings, or not listed, cannot be named: its question is told as Claude's.
  const unnamed = Object.keys(asking).filter(id => !shown.some(run => run.id === id))
  const isWaiting = state?.status === 'waiting'
  // An agent's own question also shows as Claude's, under either name, and counts once, as the agent's.
  const isEcho = isWaiting && ECHOES.includes(state.waitingFor) && Object.keys(asking).length > 0
  if (isWaiting && !isEcho) {
    const asks = [{ key: JSON.stringify(['Claude', state.waitingFor]), since: state.since }]
    waits.push({ name: 'Claude', wants: NEEDS[state.waitingFor] ?? 'Waiting for you', asks })
  }
  if (unnamed.length > 0) {
    // Claude's time is that of this question only where it is its echo and no named agent has one open.
    const echoed = isEcho && shown.length === 0 ? state.since : undefined
    waits.push({ name: 'Claude', wants: NEEDS['worker request'], asks: unnamed.map(id => askOf(id, asking[id].since ?? echoed)) })
  }
  return waits
}

/**
 * When each wait was first seen, by session and then by wait, from what was seen before. A wait that is
 * gone is forgotten; a session that does not respond keeps its own.
 */
export function noteWaits(seen, sessions, now) {
  return new Map(
    sessions.map(session => {
      const before = seen.get(session.sessionId)
      if (session.isStale) return [session.sessionId, before]
      const keys = waitsOf(session).flatMap(wait => wait.asks.map(ask => ask.key))
      return [session.sessionId, new Map(keys.map(key => [key, before?.get(key) ?? now]))]
    }),
  )
}

/** The earliest start of these asks: as told, else when first seen, which is the least it can be. */
function startOf(asks, seen) {
  const starts = asks.map(({ key, since }) => ({ at: since ?? seen?.get(key), isLeast: since === undefined }))
  return starts.filter(start => start.at !== undefined).sort((a, b) => a.at - b.at)[0]
}

/** What waits for the person in all sessions, the longest wait first. `seen` is from noteWaits. */
export function needsOf(sessions, now, seen = new Map()) {
  return sessions
    .filter(session => !session.isStale)
    .flatMap(session =>
      waitsOf(session).map(({ name, wants, asks }) => {
        const start = startOf(asks, seen.get(session.sessionId))
        // A clock set back gives no time below nothing; one of unknown length comes last.
        const ms = start ? Math.max(0, now - start.at) : -1
        const time = start ? `${start.isLeast ? 'at least ' : ''}${waited(ms)}` : ''
        return { name, project: tabName(session), wants, time, ms }
      }),
    )
    .sort((a, b) => b.ms - a.ms)
    .map(({ ms, ...one }) => one)
}
