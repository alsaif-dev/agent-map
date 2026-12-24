import type { AgentInfo, EngineInterface, Register, SessionContextUsage, SessionState } from 'claude-code'

// Shares the facts of this session in one file. The Agent Map app does everything else.

type Action = { tool: string; detail: string }
type Call = Action & { id: string }
type Agent = {
  id: string
  kind: string
  title: string
  status: string
  model: string
  effort: string
  parentId: string
  startTime: number
  endedAt: number
  /** As Claude Code shows them: its latest request's input and all its output. */
  tokens: number
  window: number
  /** All its requests together. */
  used: { input: number; cached: number; output: number; usd: number }
}

/** This plugin's, as .claude-plugin/plugin.json has it. */
const VERSION = '2.7.0'

/**
 * How long the agent list may fail before the rest is shared without it. The last file stays meanwhile,
 * so this and the five seconds between writes stay under the app's 15 (STALE_MS, src-tauri/src/sessions.rs).
 */
const UNLISTED_MS = 8_000

/** The statuses of an agent that has not ended. */
const ACTIVE = ['pending', 'running', 'waiting', 'idle']

const fresh = () => ({
  startedAt: 0,
  /** The project's folder, as last told. */
  cwd: undefined as string | undefined,
  task: '',
  /** Whether Claude has the turn; null until a turn is heard of. */
  isBusy: null as boolean | null,
  /** The session had spent before it was first read, so not all of its usage is known. */
  isPartial: null as boolean | null,
  /** What the session is doing, in Claude Code's own words. */
  /** While it waits for the person, since when. */
  state: { status: 'idle' } as SessionState & { since?: number },
  effort: '',
  agents: {} as Record<string, Agent>,
  roster: {} as Record<string, { name: string; source: string; description: string }>,
  /** The tool calls each agent has running now, by id; Claude's own are under ''. */
  calls: {} as Record<string, Call[]>,
  /** The call each agent is asking the person to approve, and since when, by id. */
  asking: {} as Record<string, Action & { since?: number }>,
  /** What each agent handed back, by id. */
  results: {} as Record<string, string>,
})

let facts = fresh()
/** An asked call's whole input, to tell it from others like it. Outside facts: it may hold a secret. */
const inputs = new WeakMap<Action, string>()
let endedId = ''
/** Results kept: the file is written whole each time. */
const MAX_RESULTS = 60
/** The context by category as last taken, for which session and from what. */
let taken: { of: unknown; tokens?: number; model: string; at: number; breakdown?: ReturnType<typeof partsOf>; isBroken?: boolean }
/** Since when the agent list has failed each time, and in which session. */
let unlisted: { of: unknown; since: number } | undefined
let written = ''
let writtenAt = 0

/** Cuts by whole characters: half an emoji would make the file unreadable. */
const cut = (text: string, max: number) => [...text.trim()].slice(0, max).join('')

function usedBy({ usage = [], cost }: AgentInfo) {
  const sum = (count: (one: (typeof usage)[number]) => number) => usage.reduce((all, one) => all + count(one), 0)
  return {
    input: sum(one => one.input_tokens + one.cache_creation_input_tokens),
    cached: sum(one => one.cache_read_input_tokens),
    output: sum(one => one.output_tokens),
    usd: cost?.usd ?? 0,
  }
}

/** Its numbers and ids alone: the rest names files, tools and skills. */
const partsOf = (all: NonNullable<SessionContextUsage['breakdown']>) => ({
  parts: all.categories.filter(one => one.kind === 'used').map(({ id = '', tokens }) => ({ id, tokens })),
  total: all.totalTokens,
  max: all.rawMaxTokens,
  source: all.autocompactSource,
  isOn: all.isAutoCompactEnabled,
})

/**
 * The home folder, by the same rule as the app's (src-tauri/src/home.rs): on Windows USERPROFILE, else HOME;
 * on macOS and Linux HOME alone, as a Windows path there (one WSL handed over) would land in the project,
 * as any that is not absolute would. Windows is told by OS, or by SystemRoot on a drive where OS is missing.
 */
const homeOf = async ($: EngineInterface) => {
  const isDrive = /^[a-z]:[\\/]/i
  const isWindows =
    (await $.env.get('OS')) === 'Windows_NT' || isDrive.test((await $.env.get('SystemRoot')) ?? '')
  const home = (await $.env.get('HOME')) ?? ''
  if (!isWindows) return home.startsWith('/') ? home : undefined
  const profile = (await $.env.get('USERPROFILE')) ?? ''
  return [profile, home].find(one => isDrive.test(one) || one.startsWith('\\\\'))
}

const fileOf = async ($: EngineInterface, id: string) => {
  const home = await homeOf($)
  return home && `${home}/.agent-map/sessions/${id}.json`
}

/** Only a file's name or Claude's own description: a command or a search may hold a secret. */
function actionOf(tool: string, args: unknown): Action {
  const input = (args ?? {}) as { file_path?: unknown; notebook_path?: unknown; description?: unknown }
  const said = ['Agent', 'Bash', 'PowerShell'].includes(tool) ? input.description : ''
  const path = ['Read', 'Edit', 'Write', 'NotebookEdit'].includes(tool) ? (input.file_path ?? input.notebook_path) : ''
  return { tool, detail: cut(String(path || said || ''), 200) }
}

/** Epoch milliseconds, by the computer's own clock where Claude Code does not answer. */
const timeOf = ($: EngineInterface) => $.clock.now().catch(() => Date.now())

function drop(agentId: string, id: string) {
  facts.calls[agentId] = (facts.calls[agentId] ?? []).filter(call => call.id !== id)
}

/** A call that ran, failed or was refused. */
function ended(e: { agent_id?: string; tool_use_id: string; tool_name: string; tool_input: unknown }) {
  const agentId = e.agent_id ?? ''
  drop(agentId, e.tool_use_id)
  const asked = facts.asking[agentId]
  if (asked?.tool === e.tool_name && inputs.get(asked) === JSON.stringify(e.tool_input)) delete facts.asking[agentId]
}

/** Whatever an agent called before is over. */
function clear(agentId: string) {
  delete facts.calls[agentId]
  delete facts.asking[agentId]
}

/** Reads the agents as they are now. */
async function look($: EngineInterface, now: number) {
  const mine = facts
  const list = await $.agent.list()
  if (mine !== facts) return list
  for (const one of list) {
    const isActive = ACTIVE.includes(one.status)
    const before = facts.agents[one.id]
    facts.agents[one.id] = {
      id: one.id,
      kind: one.type,
      title: cut(one.description || one.name || one.type, 80),
      status: one.status,
      model: one.model ?? '',
      // What was really sent, once there is a request: a model may take none.
      effort: String((one.lastRequest ?? one).effort ?? ''),
      parentId: one.parentId ?? '',
      startTime: one.startTime,
      // 0 on a finished one: it had ended when first seen, so when is unknown.
      endedAt: isActive ? 0 : before && ACTIVE.includes(before.status) ? now : (before?.endedAt ?? 0),
      tokens: one.tokenCount,
      window: one.contextWindowSize ?? 0,
      used: usedBy(one),
    }
  }
  return list
}

/** One's last numbers: it may be off the list before the next look. */
const lastLook = async ($: EngineInterface) => {
  await look($, await $.clock.now()).catch(() => {})
}

async function share($: EngineInterface) {
  const sessionId = await $.session.id()
  // Ending: it has taken its file away. After a /clear it goes on under another id.
  if (sessionId === endedId) return
  endedId = ''

  const mine = facts
  const failed: string[] = []
  /** A call that fails leaves out only what it would have told, and is named. Never with its words. */
  const tried = async <T>(name: string, call: () => Promise<T>) => {
    try {
      return await call()
    } catch {
      failed.push(name)
      return undefined
    }
  }
  const now = (await tried('clock.now', () => $.clock.now())) ?? Date.now()
  facts.startedAt ||= now
  const list = await tried('agent.list', () => look($, now))
  // The session has ended meanwhile, so none of this is the next one's.
  if (mine !== facts) return
  if (list) {
    // Claude Code drops an agent from its list some time after it ends.
    for (const one of Object.values(facts.agents)) {
      if (ACTIVE.includes(one.status) && !list.some(({ id }) => id === one.id)) Object.assign(one, { status: 'completed', endedAt: now })
    }
    const past = Object.values(facts.agents).filter(one => !ACTIVE.includes(one.status) && !list.some(({ id }) => id === one.id))
    for (const { id } of past.sort((a, b) => b.endedAt - a.endedAt).slice(MAX_RESULTS)) {
      delete facts.results[id]
    }
  }

  const used = await tried('session.usage', () => $.session.usage())
  if (mine !== facts) return
  if (used) facts.isPartial ??= (used.cost?.usd ?? 0) > 0
  if (list) unlisted = undefined
  else {
    if (unlisted?.of !== mine) unlisted = { of: mine, since: now }
    // A file without the agents would empty the map and count their usage as nobody's.
    if (now - unlisted.since < UNLISTED_MS) return
  }
  const model = await tried('session.model', () => $.session.model())
  // The project's folder: the working one moves with each cd.
  const root = await tried('session.root', () => $.session.root())
  if (mine !== facts) return
  facts.cwd = root ?? facts.cwd
  // It changes with the conversation and the model, and the person may move the compact point at any time.
  const isNew = taken?.of !== mine
  const tokens = used?.context.tokens
  if (used && (isNew || taken.tokens !== tokens || taken.model !== (model ?? '') || now - taken.at >= 30_000)) {
    const ask: typeof taken = { of: mine, tokens, model: model ?? '', at: now, breakdown: isNew ? undefined : taken.breakdown }
    taken = ask
    try {
      // Never 'full', which sends requests.
      const { breakdown } = (await $.session.usage({ breakdown: 'summary' })).context
      if (breakdown) ask.breakdown = partsOf(breakdown)
    } catch {
      ask.isBroken = true
    }
    if (mine !== facts) return
  }
  if (taken?.of === mine && taken.isBroken) failed.push('session.usage.breakdown')
  const usage = used && { context: used.context, rateLimits: used.rateLimits, usd: used.cost?.usd ?? 0, breakdown: taken.breakdown }
  // What is left out is untold.
  const text = JSON.stringify({
    sessionId,
    version: VERSION,
    model,
    usage,
    ...facts,
    agents: list ? facts.agents : undefined,
    failed: failed.join(', ') || undefined,
  })
  // Every five seconds even with nothing new, so the app knows the session is there.
  if (text === written && now - writtenAt < 5000) return
  const file = await fileOf($, sessionId)
  if (!file || mine !== facts) return
  await $.fs.write(file, `${text.slice(0, -1)},"updatedAt":${now}}`)
  written = text
  writtenAt = now
}

export const register: Register = on => {
  on('session.start', ($, e, next) => {
    // One that fails is tried again a second later.
    // Not awaited: the session's start would wait for it.
    void share($).catch(() => {})
    $.clock.every(1000, () => void share($).catch(() => {}))
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    endedId = e.sessionId
    facts = fresh()
    await fileOf($, e.sessionId)
      .then(async file => {
        if (file) await $.fs.remove(file)
      })
      .catch(() => {})
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const sent = await next(e)
    const isPerson = ['composer', 'bridge', 'sdk', 'unclassified'].includes(e.origin.kind)
    if (sent.text && isPerson && !e.command && !e.isMeta) facts.task = cut(sent.text, 160)
    return sent
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) {
      facts.isBusy = true
      clear('')
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId) await lastLook($)
    else facts.isBusy = false
    clear(e.agentId ?? '')
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    const before = facts.state
    if (before.status === 'waiting' && e.status !== 'waiting') facts.asking = {}
    // The same wait keeps its object, so also a time that is still being read.
    const isSame = e.status === 'waiting' && before.status === 'waiting' && before.waitingFor === e.waitingFor
    const state: typeof before = isSame ? Object.assign(before, e) : { ...e }
    // Set before the clock is asked, so a later state is never overwritten by this one.
    facts.state = state
    if (e.status === 'waiting' && !isSame) state.since = await timeOf($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) {
      facts.effort = String(e.effort ?? '')
      facts.isBusy = true
    }
    // A request carries the results of the calls before it, so none of them still runs.
    clear(e.agentId ?? '')
    return yield* next(e)
  })

  // Not tool.call or tool.run: a hook there changes how some tools behave, even one only passing on.
  on('tool.check', async ($, e, next) => {
    const id = e.tool_use_id
    // Without an id it is a question about a call, not a call.
    if (!id) return next(e)
    const agentId = e.agentId ?? ''
    const running = (facts.calls[agentId] ??= [])
    if (!running.some(call => call.id === id)) running.push({ id, ...actionOf(e.tool, e.input) })
    const verdict = await next(e)
    if (verdict.decision === 'deny') drop(agentId, id)
    return verdict
  })

  on('classic.PostToolUse', ($, e, next) => {
    ended(e)
    return next(e)
  })

  on('classic.PostToolUseFailure', ($, e, next) => {
    ended(e)
    return next(e)
  })

  on('classic.PermissionDenied', ($, e, next) => {
    ended(e)
    return next(e)
  })

  // Claude's own asking shows in the session's state.
  on('classic.PermissionRequest', async ($, e, next) => {
    const agentId = e.agent_id
    if (!agentId) return next(e)
    const ask: (typeof facts.asking)[string] = actionOf(e.tool_name, e.tool_input)
    inputs.set(ask, JSON.stringify(e.tool_input))
    // Set before the clock is asked, so that whatever clears it meanwhile is not undone.
    facts.asking[agentId] = ask
    ask.since = await timeOf($)
    const answer = await next(e)
    // A settings hook beneath answered it, so the person is not asked.
    if (answer.decision && facts.asking[agentId] === ask) delete facts.asking[agentId]
    return answer
  })

  on('agent.offer', async ($, e, next) => {
    const answer = await next(e)
    if (answer.isOffered && !e.agentId) {
      facts.roster[e.agent] = { name: e.agent, source: e.source, description: cut(e.description, 300) }
    }
    return answer
  })

  on('agent.report', async ($, e, next) => {
    await lastLook($)
    const answer = await next(e)
    facts.results[e.agentId] = cut(answer.text ?? '', 1500)
    return answer
  })
}
