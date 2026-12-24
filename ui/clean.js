// A session file is outside facts. Here, and only here, every field gets its type: a wrong one reads as
// the field left out.

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

const text = value => (typeof value === 'string' ? value : '')
const textIfAny = value => (typeof value === 'string' ? value : undefined)
const number = value => (Number.isFinite(value) && value >= 0 ? value : 0)
const numberIfAny = value => (Number.isFinite(value) && value >= 0 ? value : undefined)
/** A yes or no that may also be untold (null), or left out by an older mod (undefined). */
const answer = value => (value === undefined || typeof value === 'boolean' ? value : null)

const list = (value, one) => (Array.isArray(value) ? value.filter(isObject).map(one) : [])
/** An object of objects, by key: an entry that is none is left out. */
const table = (value, one) =>
  Object.fromEntries(
    Object.entries(isObject(value) ? value : {}).flatMap(([key, entry]) => (isObject(entry) ? [[key, one(entry, key)]] : [])),
  )

/** `since` is when a wait for the person began; an older mod told none. */
const stateOf = value =>
  isObject(value) ? { status: text(value.status), waitingFor: text(value.waitingFor), since: numberIfAny(value.since) } : undefined

const runOf = (run, id) => ({
  id: text(run.id) || id,
  kind: text(run.kind),
  title: text(run.title),
  status: text(run.status),
  model: text(run.model),
  effort: textIfAny(run.effort),
  parentId: text(run.parentId),
  startTime: number(run.startTime),
  endedAt: number(run.endedAt),
  tokens: number(run.tokens),
  window: number(run.window),
  used: isObject(run.used)
    ? { input: number(run.used.input), cached: number(run.used.cached), output: number(run.used.output), usd: number(run.used.usd) }
    : undefined,
})

/** A limit with no reading says nothing. A time that is none is not told. */
const limitsOf = value =>
  list(value, one => ({
    kind: text(one.kind),
    percentUsed: numberIfAny(one.percentUsed),
    resetsAt: Number.isNaN(Date.parse(textIfAny(one.resetsAt))) ? undefined : one.resetsAt,
  })).filter(one => one.percentUsed !== undefined)

function breakdownOf(value) {
  if (!isObject(value) || !numberIfAny(value.max)) return undefined
  const { parts, total, max, source, isOn } = value
  return { parts: list(parts, part => ({ id: text(part.id), tokens: number(part.tokens) })), total: number(total), max, source: text(source), isOn: isOn === true }
}

function usageOf(value) {
  const { usd, context, rateLimits, breakdown } = isObject(value) ? value : {}
  return {
    usd: numberIfAny(usd),
    context: isObject(context) ? { tokens: numberIfAny(context.tokens) } : undefined,
    rateLimits: limitsOf(rateLimits),
    breakdown: breakdownOf(breakdown),
  }
}

export const rosterEntries = value =>
  list(Object.values(isObject(value) || Array.isArray(value) ? value : {}), one => ({
    name: text(one.name),
    source: text(one.source),
    description: text(one.description),
  })).filter(one => one.name)

const action = one => ({ tool: text(one.tool), detail: text(one.detail) })
const ask = one => ({ ...action(one), since: numberIfAny(one.since) })

export const cleanSession = raw => ({
  sessionId: text(raw.sessionId),
  startedAt: number(raw.startedAt),
  updatedAt: number(raw.updatedAt),
  isStale: raw.isStale === true,
  isUnnamed: raw.isUnnamed === true,
  title: textIfAny(raw.title),
  // Of a newer mod: its version, and the calls to Claude Code that failed.
  version: textIfAny(raw.version),
  failed: textIfAny(raw.failed),
  cwd: text(raw.cwd),
  model: text(raw.model),
  effort: text(raw.effort),
  task: text(raw.task),
  isBusy: answer(raw.isBusy),
  isPartial: answer(raw.isPartial),
  state: stateOf(raw.state),
  usage: usageOf(raw.usage),
  agents: table(raw.agents, runOf),
  roster: rosterEntries(raw.roster),
  // Left out by an older mod, which tells no calls.
  calls: isObject(raw.calls)
    ? Object.fromEntries(Object.entries(raw.calls).map(([id, calls]) => [id, list(calls, action)]))
    : undefined,
  asking: table(raw.asking, ask),
  results: Object.fromEntries(Object.entries(isObject(raw.results) ? raw.results : {}).filter(([, result]) => typeof result === 'string')),
  settings: table(raw.settings, one => ({ model: text(one.model), effort: text(one.effort), description: text(one.description) })),
})
