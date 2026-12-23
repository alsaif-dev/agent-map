// Who used how much, by day and by project, worked out from the running totals the sessions tell.
// Kept are only days, project and agent names, ids and numbers. `usd` is the estimated price, which
// is what shares are told by; it is never shown.

import { isShown, isUntold, nameOf, projectName } from './model.js'

const DAY = 86_400_000
const KEPT_DAYS = 366
const KEPT_SEEN = 30 * DAY
/** Sums of prices differ in their last places. */
const SLACK = 1e-9

/** Who is not an agent's name. */
const CLAUDE = ''
const UNKNOWN = '?'
const OTHERS = '*'
const NAMES = { [CLAUDE]: 'Claude', [UNKNOWN]: 'Not known', [OTHERS]: 'Other agents' }

/** `since`: from when it counts. */
export const emptyHistory = now => ({ version: 1, since: now, days: {}, seen: {} })

/** The calendar day here, as '2026-12-22'. */
export function dayOf(time) {
  const date = new Date(time)
  const two = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** `count` days back from today, by the calendar, so that a change of clocks skips none. */
function daysBack(now, count) {
  const date = new Date(now)
  date.setDate(date.getDate() - count)
  return dayOf(date)
}

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined)

const whoIs = kind => (kind && !isShown(kind) ? OTHERS : nameOf(kind || '') || 'Agent')

/**
 * What a session has used beyond what was last seen of it, and what is seen of it now. Claude Code keeps
 * a resumed session's id and whole total, but starts it anew (`startedAt`), with no agents, and what an
 * agent used from zero. `isPartial` then says that the total holds more than the agents told. That leaves
 * unknown only what was used between the last look before such a start and the first look after it: from
 * then on all of the start's agents are told, and the rest of the growth is Claude's.
 */
function lookAt(session, before, now, added) {
  const startedAt = session.startedAt ?? 0
  const project = projectName(session)
  const add = (who, usd, tokens = 0) => {
    if (usd > SLACK || tokens > 0) added.push({ project, who, usd: Math.max(0, usd), tokens })
  }
  // Counted from zero again: a new start with a lower total, all of which the agents account for. A lower
  // one without that is an older one, as where two processes write the same session.
  const isAgain = before && !session.isPartial && session.usage.usd < before.total - SLACK && startedAt > before.startedAt
  const was = before && !isAgain ? before : { startedAt, total: 0, own: 0, past: 0, runs: {} }
  const total = Math.max(was.total, session.usage.usd)
  // What earlier counts of agents came to, which stays theirs.
  let past = was.past ?? 0
  const runs = { ...was.runs }
  const grown = []
  for (const run of session.runs) {
    const usd = run.used?.usd ?? 0
    const tokens = run.tokens ?? 0
    let [seenUsd, seenTokens, seenStart] = own(runs, run.id) ?? [0, 0, startedAt]
    if (usd < seenUsd - SLACK && startedAt > seenStart) {
      past += seenUsd
      seenUsd = 0
    }
    // Tokens shrink when an agent's context is compacted, which is no new start.
    grown.push({ who: whoIs(run.kind), usd: usd - seenUsd, tokens: Math.max(0, tokens - seenTokens) })
    runs[run.id] = [Math.max(usd, seenUsd), Math.max(tokens, seenTokens), Math.max(startedAt, seenStart)]
  }
  // What was counted while the agents were untold ('Not known') may hold theirs: now that they are told,
  // that much of theirs is not counted again.
  const untold = isUntold(session)
  const theirs = grown.reduce((sum, one) => sum + Math.max(0, one.usd), 0)
  const again = untold ? 0 : Math.min(was.unsure ?? 0, theirs)
  for (const { who, usd, tokens } of grown) add(who, again ? usd * (1 - again / theirs) : usd, tokens)
  const counted = was.own - again
  // Claude's is what the agents did not use. Their price and the total are not read at one moment, so
  // only what goes beyond the most counted so far is new.
  const rest = total - past - Object.values(runs).reduce((sum, [usd]) => sum + usd, 0)
  // Of a partial one never seen, the rest may be from long ago.
  // `before.startedAt` is the newest start seen: another one than that has not been followed.
  const isUnfollowed = untold || (session.isPartial && startedAt !== before?.startedAt)
  if (before || !session.isPartial) add(isUnfollowed ? UNKNOWN : CLAUDE, rest - counted)
  const most = Math.max(counted, rest)
  const unsure = untold ? (was.unsure ?? 0) + most - counted : 0
  return { at: now, startedAt: Math.max(startedAt, was.startedAt ?? 0), total, own: most, past, runs, ...(unsure > SLACK && { unsure }) }
}

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const isSum = value => Number.isFinite(value) && value >= 0
const isSeenRun = run => Array.isArray(run) && run.length === 3 && run.every(isSum)
const isSeen = one => isObject(one) && [one.at, one.startedAt, one.total, one.own, one.past ?? 0, one.unsure ?? 0].every(Number.isFinite) && isObject(one.runs)
const only = (object, is) => Object.fromEntries(Object.entries(object).filter(([, value]) => is(value)))

const checked = new WeakSet()

/** What of a saved history can be read: an odd entry is left out, and the rest kept. */
function sound(saved) {
  if (checked.has(saved)) return saved
  const { days, seen, ...history } = isObject(saved) ? saved : {}
  const each = (object, of) =>
    Object.fromEntries(Object.entries(isObject(object) ? object : {}).flatMap(([key, value]) => (isObject(value) ? [[key, of(value)]] : [])))
  const clean = {
    ...history,
    version: 1,
    since: Number.isFinite(history.since) ? history.since : Date.now(),
    days: each(days, projects => each(projects, people => only(people, sum => isObject(sum) && isSum(sum.usd) && isSum(sum.tokens)))),
    seen: Object.fromEntries(
      Object.entries(only(isObject(seen) ? seen : {}, isSeen)).map(([id, one]) => [id, { ...one, runs: only(one.runs, isSeenRun) }]),
    ),
  }
  // The same object where all of it was good, so that nothing is written for having looked.
  const result = JSON.stringify(clean) === JSON.stringify(saved) ? saved : clean
  checked.add(result)
  return result
}

/**
 * What the sessions have used since last seen. A session never seen counts only if it began after the
 * counting did; of any other, what it used before is not known to be new.
 */
export function additions(seen, since, sessions, now) {
  const next = { ...seen }
  const added = []
  let isChanged = false
  for (const session of sessions) {
    // An older mod tells no usage, and before its first look nothing says whose it is.
    // And one with no folder is counted by its name, so not before that is read.
    if (typeof session.usage.usd !== 'number' || session.isPartial === null || session.isUnnamed) continue
    const id = session.sessionId
    const before = own(seen, id)
    const isNew = session.startedAt >= since && session.startedAt > now - KEPT_SEEN
    const found = []
    let after
    // One that cannot be worked out must not stop the others being counted.
    try {
      after = lookAt(session, before, now, found)
    } catch (error) {
      console.error(error)
      continue
    }
    if (before || isNew) added.push(...found)
    if (!before && (!isNew || session.isPartial)) after.own = Math.max(0, after.own)
    // Nothing of that one was counted, so nothing can be counted again when its agents are told.
    if (!before && isNew && session.isPartial) delete after.unsure
    // Everything but the time of the look, which alone is written once a day, to keep it from being
    // dropped as long gone.
    const told = one => JSON.stringify([one.startedAt, one.total, one.own, one.past, one.runs, one.unsure])
    if (before && told(before) === told(after) && now - before.at < DAY) continue
    next[id] = after
    isChanged = true
  }
  return { seen: isChanged ? next : seen, added }
}

/** The history with what is new counted to today. The same object where nothing changed. */
export function record(saved, sessions, now) {
  const history = sound(saved)
  const { seen, added } = additions(history.seen, history.since, sessions, now)
  const oldest = daysBack(now, KEPT_DAYS - 1)
  const gone = Object.keys(history.days).filter(day => day < oldest)
  const left = Object.entries(seen).filter(([, one]) => one.at >= now - KEPT_SEEN)
  if (seen === history.seen && !gone.length && left.length === Object.keys(seen).length) return history

  const days = { ...history.days }
  for (const day of gone) delete days[day]
  if (added.length) {
    const today = dayOf(now)
    const projects = structuredClone(own(days, today) ?? {})
    for (const { project, who, usd, tokens } of added) {
      const people = own(projects, project) ?? (projects[project] = {})
      const sum = own(people, who) ?? (people[who] = { usd: 0, tokens: 0 })
      sum.usd += usd
      sum.tokens += tokens
    }
    days[today] = projects
  }
  return { ...history, days, seen: Object.fromEntries(left) }
}

/** What the panel shows: `period` days up to today, of one project or (`project` '') of all. */
export function summaryOf(saved, { period, project }, now) {
  const history = sound(saved)
  const projects = [...new Set(Object.values(history.days).flatMap(Object.keys))].sort((a, b) => a.localeCompare(b))
  const sums = new Map()
  const bars = Array.from({ length: period }, (_, i) => {
    const day = daysBack(now, period - 1 - i)
    const bar = { day, claude: 0, agents: 0, unknown: 0 }
    for (const [name, people] of Object.entries(own(history.days, day) ?? {})) {
      if (project && name !== project) continue
      for (const [who, { usd, tokens }] of Object.entries(people)) {
        bar[who === CLAUDE ? 'claude' : who === UNKNOWN ? 'unknown' : 'agents'] += usd
        const sum = sums.get(who) ?? { usd: 0, tokens: 0 }
        sums.set(who, { usd: sum.usd + usd, tokens: sum.tokens + tokens })
      }
    }
    return bar
  })
  const total = bars.reduce((sum, bar) => sum + bar.claude + bar.agents + bar.unknown, 0)
  const share = usd => (total > 0 ? (usd / total) * 100 : 0)
  // What the chart shows starts where the counting did.
  const [since] = [dayOf(history.since), ...Object.keys(history.days)].sort()
  return {
    isEmpty: projects.length === 0,
    projects,
    since: history.since,
    // Today always: a clock may have been set back to before the counting began.
    bars: bars.filter(bar => bar.day >= since || bar.day === dayOf(now)),
    total,
    agentShare: share(bars.reduce((sum, bar) => sum + bar.agents, 0)),
    who: [...sums]
      .map(([who, { usd, tokens }]) => ({
        name: own(NAMES, who) ?? who,
        kind: who === CLAUDE ? 'claude' : who === UNKNOWN ? 'unknown' : 'agents',
        usd,
        share: share(usd),
        tokens,
      }))
      .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens),
  }
}
