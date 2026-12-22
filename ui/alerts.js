// What is worth telling the person about, from one look at the sessions to the next.

import { claudeOf, nameOf, tabName } from './model.js'

/** Ready has to hold this long: between an agent ending and Claude taking up its result there is a moment of it. */
export const SETTLE = 3000

const ENDED = { completed: 'finished', failed: 'failed' }

const cut = text => ([...text].length > 100 ? `${[...text].slice(0, 99).join('')}…` : text)
const listed = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0])
const bodyOf = (text, session) => [cut(text.trim()), tabName(session)].filter(Boolean).join(' · ')
const agentName = run => nameOf(run.kind || '') || 'Agent'

/** One session against how it was last seen; `before` is undefined the first time, which tells nothing. */
function lookAt(session, before, now, found) {
  const { state, action } = claudeOf(session)
  // The agents that are shown: one left out cannot be named, so its question is told as Claude's.
  const asking = session.agents.filter(run => run.id in session.asking).map(run => run.id)
  const next = {
    state,
    asking,
    // Runs no longer listed are kept, so that one that comes back is not told twice.
    runs: { ...before?.runs, ...Object.fromEntries(session.runs.map(run => [run.id, run.status])) },
    readyAt: undefined,
  }
  if (!before) return next

  for (const run of session.agents) {
    if (asking.includes(run.id) && !before.asking.includes(run.id)) {
      found.push({ kind: 'needs', name: agentName(run), body: bodyOf(`Waiting for your approval: ${run.title}`, session) })
    }
    const kind = ENDED[run.status]
    const was = before.runs[run.id]
    // One never seen at work counts only if it is known when it ended.
    if (kind && (was === undefined ? run.endedAt > 0 : !(was in ENDED) && was !== 'killed')) {
      found.push({ kind, name: agentName(run), body: bodyOf(run.title, session) })
    }
  }

  // An agent's own question also shows as Claude's, and is told once, as the agent's.
  if (state === 'Needs you' && before.state !== 'Needs you' && asking.length === 0) {
    found.push({ kind: 'needs', name: 'Claude', body: bodyOf(action, session) })
  }

  if (state === 'Ready') {
    const wasAtWork = before.state !== 'Ready' && before.state !== 'Needs you'
    next.readyAt = wasAtWork ? now : before.readyAt
    if (next.readyAt !== undefined && now - next.readyAt >= SETTLE) {
      found.push({ kind: 'done', name: 'Claude', body: bodyOf(session.task, session) })
      next.readyAt = undefined
    }
  }
  return next
}

const TITLES = {
  needs: names => `${listed(names)} ${names.length > 1 ? 'need' : 'needs'} you`,
  finished: names => `${listed(names)} finished`,
  failed: names => `${listed(names)} failed`,
  done: () => 'Claude is done',
}

/**
 * `look` is what the call before returned (an empty Map at first). Returns the next one and the events,
 * those of one kind together: each is `{ kind, title, body }`.
 */
export function alertsOf(look, sessions, now) {
  const next = new Map()
  const found = []
  for (const session of sessions) {
    const before = look.get(session.sessionId)
    // One not responding tells nothing, and is picked up again from where it was.
    if (session.isStale) {
      if (before) next.set(session.sessionId, before)
      continue
    }
    // One that cannot be worked out must not keep the others from being told of.
    try {
      next.set(session.sessionId, lookAt(session, before, now, found))
    } catch (error) {
      console.error(error)
      if (before) next.set(session.sessionId, before)
    }
  }
  const events = Object.entries(TITLES).flatMap(([kind, title]) => {
    const own = found.filter(one => one.kind === kind)
    if (own.length === 0) return []
    return [{ kind, title: title([...new Set(own.map(one => one.name))]), body: [...new Set(own.map(one => one.body))].join('\n') }]
  })
  return { look: next, events }
}
