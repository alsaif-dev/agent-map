import type { AgentInfo, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
// What the app is tested to read (ui/fixture.test.js), so a change here alone fails.
// @ts-ignore Plain data, with no types of its own.
import fixture from './shared.fixture.mjs'

const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const
const USER = { plugin: 'user', tier: 'user' } as const

const agent = (over: Partial<AgentInfo>): AgentInfo => ({
  id: 'a1',
  description: 'Find the login bug',
  type: 'Explore',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Find the login bug',
  startTime: 0,
  cwd: '/',
  model: 'claude-haiku-5-5',
  contextWindowSize: 200_000,
  tokenCount: 50_000,
  tokenSamples: [],
  hasRow: true,
  ...over,
})

function engine(
  on: On,
  list: () => AgentInfo[],
  id = () => 's-1',
  usd = () => 2,
  env: Record<string, string> = { OS: 'Windows_NT', USERPROFILE: 'C:/home' },
) {
  const files = new Map<string, string>()
  /** The engine's calls that fail now, by name. */
  const broken = new Set<string>()
  const removed: string[] = []
  const unless = <T>(name: string, value: T) => {
    // As Claude Code's own errors may, it names a file.
    if (broken.has(name)) throw new Error(`${name} failed reading C:/home/secret`)
    return value
  }
  /** What the context is read from, and how often it was broken down. */
  const window = { tokens: 50_000, model: 'claude-opus-5-6', asked: [] as unknown[], isBroken: false, limits: [] as object[] }
  const clock = mock.clock(on)
  mock.env(on, env)
  on('session.id', () => ({ value: id() }))
  on('session.root', () => unless('session.root', { value: 'C:/work/shop' }))
  on('session.model', () => unless('session.model', { value: window.model }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('fs.write', (_, e) => {
    files.set(e.path.replace(/\\/g, '/'), e.text)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    removed.push(e.path)
    files.delete(e.path.replace(/\\/g, '/'))
    return { value: undefined }
  })
  on('agent.list', () => unless('agent.list', { value: list() }))
  on('agent.offer', () => ({ isOffered: true }))
  on('agent.report', (_, e) => ({ text: e.text.replace('hunter2', '***') }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.usage', (_, e) => {
    unless('session.usage', 0)
    const context = { window: 200_000, tokens: window.tokens, percent: 25 }
    const value = { startedAt: 0, context, rateLimits: window.limits as never, cost: { usd: usd() } }
    if (!e.breakdown) return { value }
    window.asked.push(e.breakdown)
    if (window.isBroken) throw new Error('no breakdown')
    const row = (id: string, kind: string, tokens: number) => ({ id, kind, tokens, name: 'private', color: 'x', isDeferred: false })
    const breakdown = {
      categories: [row('messages', 'used', window.tokens), row('free_space', 'free', 1), row('mcp_tools_deferred', 'deferred', 2)],
      totalTokens: window.tokens,
      rawMaxTokens: 400_000,
      autocompactSource: 'auto',
      isAutoCompactEnabled: true,
      memoryFiles: [{ path: 'private', tokens: 1 }],
    }
    return { value: { ...value, context: { ...context, breakdown } } } as never
  })
  on('session.state', (_, e) => ({ status: e.status }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
  })
  // A call described 'no' is refused; 'wait' runs until released.
  const held: (() => void)[] = []
  on('tool.check', (_, e) => ({ decision: (e.input as { description?: string }).description === 'no' ? 'deny' : 'allow' }))
  on('tool.run', async (_, e) => {
    if ((e as { description?: string }).description?.startsWith('wait')) await new Promise<void>(done => held.push(done))
    return { result: {} }
  })
  // What a settings hook beneath answers: nothing, unless the request is described 'hooked'.
  on('classic.PermissionRequest', (_, e) =>
    (e.tool_input as { description?: string }).description === 'hooked' ? { decision: { behavior: 'allow' as const } } : {},
  )
  for (const event of ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied'] as const) {
    on(`classic.${event}`, () => ({}))
  }
  /** What the app would read now. */
  const shared = () => JSON.parse([...files.values()][0] ?? '{}')
  return { clock, files, shared, held, window, broken, removed }
}

test('an agent goes from working to finished, and stays once it leaves the list', async ($, on) => {
  const usage = [
    { model: 'x', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
  ]
  let list = [agent({ effort: 'high', usage, cost: { usd: 0.5 } })]
  const { clock, shared } = engine(on, () => list)
  await $.session.start(START)
  await clock.advance(65_000)
  expect(shared().cwd).toBe('C:/work/shop')
  expect(shared().agents.a1.status).toBe('running')
  expect(shared().agents.a1.model).toBe('claude-haiku-5-5')
  expect(shared().agents.a1.effort).toBe('high')
  expect(shared().agents.a1.used).toEqual({ input: 30, cached: 100, output: 5, usd: 0.5 })
  expect(shared().usage.context.percent).toBe(25)
  expect(shared().agents.a1.endedAt).toBe(0)

  list = []
  await clock.advance(1_000)
  expect(shared().agents.a1.status).toBe('completed')
  expect(shared().agents.a1.endedAt).toBe(66_000)
})

test('shares the task, the roster and results, but no command', async ($, on) => {
  const { clock, files, shared } = engine(on, () => [])
  await $.session.start(START)
  await $.prompt.submit({ text: `${'a'.repeat(159)}😀 more`, wait: true, origin: { kind: 'sdk' } })
  await $.prompt.submit({ text: 'background job done', wait: true, origin: { kind: 'task-notification' } })
  await $.agent.offer({ agent: 'builder', description: 'Builds', source: 'userSettings', provider: USER })
  await $.agent.report({ agentId: 'a1', subagentType: 'x', provider: USER, status: 'completed', text: 'Found hunter2' })
  // With many MCP tools connected, the call's own overloads are too deep for tsc.
  const call = $.tool.call as unknown as (input: object) => Promise<unknown>
  await call({ tool: 'Bash', command: 'curl -H secret', description: 'Check the site' })
  await call({ tool: 'mcp__x__send', description: 'secret', file_path: 'secret', agentId: 'a1' })
  await clock.advance(1_000)

  expect(shared().task).toBe(`${'a'.repeat(159)}😀`)
  expect(shared().roster.builder.description).toBe('Builds')
  expect(shared().results.a1).toBe('Found ***')
  expect([...files.values()].join('').includes('secret')).toBe(false)
})

test('only the main loop makes Claude busy', async ($, on) => {
  const { clock, shared } = engine(on, () => [])
  await $.session.start(START)
  await $.turn.start({ text: 'go', turnId: 't1', agentId: 'a1' })
  await clock.advance(1_000)
  expect(shared().isBusy).toBe(null)
  await $.turn.start({ text: 'go', turnId: 't2' })
  await clock.advance(1_000)
  expect(shared().isBusy).toBe(true)
})

test('writes on a change or every five seconds, and follows a /clear until the end', async ($, on) => {
  let id = 's-1'
  // A home that is absolute on macOS and Linux, and rooted on Windows, where the engine puts a drive before it.
  const { clock, files, shared } = engine(on, () => [agent({})], () => id, undefined, { HOME: '/home' })
  await $.session.start(START)
  await clock.advance(1_000)
  const at = shared().updatedAt
  await clock.advance(3_000)
  expect(shared().updatedAt).toBe(at)
  await clock.advance(3_000)
  expect(shared().updatedAt > at).toBe(true)

  await $.session.end({ reason: 'clear', sessionId: 's-1', resume: { id: 's-1' } })
  await clock.advance(1_000)
  expect(files.size).toBe(0)
  id = 's-2'
  await clock.advance(1_000)
  expect([...files.keys()].map(file => file.replace(/^[a-z]:/i, ''))).toEqual(['/home/.agent-map/sessions/s-2.json'])

  await $.session.end({ reason: 'other', sessionId: 's-2', resume: { id: 's-2' } })
  await clock.advance(10_000)
  expect(files.size).toBe(0)
})

type Engine = import('claude-code/testing').Engine

/** Raises a call; with many MCP tools connected, its own overloads are too deep for tsc. */
const caller = ($: Engine) => $.tool.call as unknown as (input: object) => Promise<unknown>

/** The calls shared as running, without their ids. */
const running = (calls: Record<string, { tool: string; detail: string }[]>, id = '') =>
  (calls[id] ?? []).map(({ tool, detail }) => [tool, detail])

/** What the classic events after a call are told, for the call shared at `at`. */
const over = (calls: Record<string, { id: string }[]>, description: string, agentId = '', at = 0) => ({
  tool_name: 'Bash',
  tool_input: { command: 'x', description },
  tool_use_id: calls[agentId]?.[at]?.id ?? '',
  ...(agentId ? { agent_id: agentId } : {}),
})

const step = async ($: Engine, agentId?: string) => {
  const stream = $.turn.step({ turnId: 't1', index: 1, model: 'x', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for await (const _ of stream) void _
}

test('parallel calls are shared while they run, each ended by its own id', async ($, on) => {
  const { clock, shared, held } = engine(on, () => [])
  await $.session.start(START)
  const call = caller($)
  const all = [
    call({ tool: 'Bash', command: 'secret', description: 'wait one' }),
    call({ tool: 'Bash', command: 'secret', description: 'wait two' }),
    call({ tool: 'Bash', command: 'secret', description: 'wait there', agentId: 'a1' }),
  ]
  await clock.advance(1_000)
  expect(running(shared().calls)).toEqual([['Bash', 'wait one'], ['Bash', 'wait two']])
  expect(running(shared().calls, 'a1')).toEqual([['Bash', 'wait there']])

  await $.classic.PostToolUse({ ...over(shared().calls, 'wait two', '', 1), tool_response: {} })
  await $.classic.PostToolUseFailure({ ...over(shared().calls, 'wait there', 'a1'), error: 'no' })
  await clock.advance(1_000)
  expect(running(shared().calls)).toEqual([['Bash', 'wait one']])
  expect(running(shared().calls, 'a1')).toEqual([])
  held.forEach(done => done())
  await Promise.all(all)
})

test('a refused call is not listed, and a turn or step ends what was left', async ($, on) => {
  const { clock, shared } = engine(on, () => [])
  await $.session.start(START)
  const call = caller($)
  await call({ tool: 'Bash', command: 'x', description: 'no' })
  await clock.advance(1_000)
  expect(running(shared().calls)).toEqual([])

  // No end is told of these.
  await call({ tool: 'Bash', command: 'x', description: 'left' })
  await call({ tool: 'Bash', command: 'x', description: 'left', agentId: 'a1' })
  await call({ tool: 'Bash', command: 'x', description: 'left', agentId: 'a2' })
  await clock.advance(1_000)
  await $.classic.PermissionDenied({ ...over(shared().calls, 'left', 'a2'), reason: 'no' })
  await step($, 'a1')
  await clock.advance(1_000)
  expect(running(shared().calls, 'a2')).toEqual([])
  expect(running(shared().calls, 'a1')).toEqual([])
  expect(running(shared().calls)).toEqual([['Bash', 'left']])

  await $.turn.start({ text: 'go', turnId: 't2' })
  await call({ tool: 'Bash', command: 'x', description: 'left', agentId: 'a1' })
  await clock.advance(1_000)
  expect(running(shared().calls)).toEqual([])
  await call({ tool: 'Bash', command: 'x', description: 'left' })
  await $.turn.complete({ turnId: 't1', agentId: 'a1', reason: 'aborted', answer: '', durationMs: 1, isAborted: true } as never)
  await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 1 } as never)
  await clock.advance(1_000)
  expect(running(shared().calls, 'a1')).toEqual([])
  expect(running(shared().calls)).toEqual([])
})

test("an agent's asking is shared until its call ends or nothing waits", async ($, on) => {
  const { clock, files, shared } = engine(on, () => [])
  await $.session.start(START)
  const ask = (agent_id?: string) =>
    $.classic.PermissionRequest({
      tool_name: 'Bash',
      tool_input: { command: 'secret', description: 'Push it' },
      ...(agent_id ? { agent_id } : {}),
    })
  await ask()
  await ask('a1')
  await clock.advance(1_000)
  expect(shared().asking).toEqual({ a1: { tool: 'Bash', detail: 'Push it', since: 0 } })
  expect([...files.values()].join('').includes('secret')).toBe(false)

  const done = { tool_name: 'Bash', tool_use_id: 'u1', tool_response: {}, agent_id: 'a1' }
  // The same tool and description, but another call.
  await $.classic.PostToolUse({ ...done, tool_input: { command: 'other', description: 'Push it' } })
  await clock.advance(1_000)
  expect(Object.keys(shared().asking)).toEqual(['a1'])
  await $.classic.PostToolUse({ ...done, tool_input: { command: 'secret', description: 'Push it' } })
  await clock.advance(1_000)
  expect(shared().asking).toEqual({})

  await ask('a1')
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(1_000)
  expect(Object.keys(shared().asking)).toEqual(['a1'])
  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  expect(shared().asking).toEqual({})
})

test('the time a wait began is shared, kept while it is the same wait, and new for a new one', async ($, on) => {
  const { clock, files, shared } = engine(on, () => [])
  await $.session.start(START)
  await clock.advance(2_000)
  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { description: 'Push it' }, agent_id: 'a1' })
  await $.session.state({ status: 'waiting', waitingFor: 'worker request' })
  await clock.advance(3_000)
  expect(shared().asking.a1.since).toBe(2_000)
  expect(shared().state).toEqual({ status: 'waiting', waitingFor: 'worker request', since: 2_000 })

  // Told again, it is the same wait, and nothing new is written.
  const last = [...files.values()][0]
  await $.session.state({ status: 'waiting', waitingFor: 'worker request' })
  await clock.advance(1_000)
  expect([...files.values()][0]).toBe(last)
  expect(shared().state.since).toBe(2_000)

  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(1_000)
  expect(shared().state.since).toBe(6_000)

  await $.session.state({ status: 'busy' })
  await clock.advance(1_000)
  expect(shared().state).toEqual({ status: 'busy' })
  expect(shared().asking).toEqual({})

  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(1_000)
  expect(shared().state.since).toBe(8_000)
})

test('a request cleared while its time is read stays cleared', async ($, on) => {
  const { clock, shared } = engine(on, () => [])
  await $.session.start(START)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  const asked = $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { description: 'Push it' }, agent_id: 'a1' })
  await Promise.all([asked, $.session.state({ status: 'busy' })])
  await clock.advance(1_000)
  expect(shared().asking).toEqual({})
})

test('a request a settings hook answers asks nothing of the person', async ($, on) => {
  const { clock, shared } = engine(on, () => [])
  await $.session.start(START)
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { description: 'hooked' }, agent_id: 'a1' })
  expect(answer.decision).toEqual({ behavior: 'allow' })
  await clock.advance(1_000)
  expect(shared().asking).toEqual({})
})

test('a step of the main loop makes Claude busy, one of an agent does not', async ($, on) => {
  const { clock, shared } = engine(on, () => [])
  await $.session.start(START)
  await step($, 'a1')
  await clock.advance(1_000)
  expect(shared().isBusy).toBe(null)
  await step($)
  await clock.advance(1_000)
  expect(shared().isBusy).toBe(true)
})

test('usage is partial when the session had already spent, anew after a /clear', async ($, on) => {
  let usd = 2
  let id = 's-1'
  const { clock, shared } = engine(on, () => [], () => id, () => usd)
  await $.session.start(START)
  await clock.advance(1_000)
  expect(shared().isPartial).toBe(true)

  usd = 0
  await $.session.end({ reason: 'clear', sessionId: 's-1', resume: { id: 's-1' } })
  id = 's-2'
  await clock.advance(1_000)
  usd = 3
  await clock.advance(5_000)
  expect(shared().isPartial).toBe(false)
})

test('an agent finished when first seen has no known end', async ($, on) => {
  let list = [agent({ status: 'completed' }), agent({ id: 'a2' })]
  const { clock, shared } = engine(on, () => list)
  await $.session.start(START)
  await clock.advance(2_000)
  expect(shared().agents.a1.endedAt).toBe(0)
  list = [agent({ status: 'completed' }), agent({ id: 'a2', status: 'failed' })]
  await clock.advance(1_000)
  expect(shared().agents.a2.endedAt).toBe(3_000)
  list = []
  await clock.advance(1_000)
  expect(shared().agents.a1.endedAt).toBe(0)
  expect(shared().agents.a1.status).toBe('completed')
  expect(shared().agents.a2.endedAt).toBe(3_000)
})

test('the context is broken down only when it can have changed', async ($, on) => {
  const { clock, files, shared, window } = engine(on, () => [])
  await $.session.start(START)
  await clock.advance(20_000)
  expect(window.asked).toEqual(['summary'])
  expect(shared().usage.breakdown).toEqual({
    parts: [{ id: 'messages', tokens: 50_000 }],
    total: 50_000,
    max: 400_000,
    source: 'auto',
    isOn: true,
  })
  expect([...files.values()].join('').includes('private')).toBe(false)

  window.tokens = 60_000
  await clock.advance(1_000)
  expect(window.asked.length).toBe(2)
  expect(shared().usage.breakdown.total).toBe(60_000)
  window.model = 'claude-sonnet-5-6'
  await clock.advance(1_000)
  expect(window.asked.length).toBe(3)
  await clock.advance(29_000)
  expect(window.asked.length).toBe(3)
  await clock.advance(1_000)
  expect(window.asked.length).toBe(4)
})

test('a breakdown that fails leaves the rest shared, and /clear drops the old one', async ($, on) => {
  let id = 's-1'
  const { clock, shared, window } = engine(on, () => [], () => id)
  await $.session.start(START)
  await clock.advance(1_000)
  expect(shared().usage.breakdown.total).toBe(50_000)

  window.isBroken = true
  await $.session.end({ reason: 'clear', sessionId: 's-1', resume: { id: 's-1' } })
  id = 's-2'
  await clock.advance(1_000)
  expect(shared().sessionId).toBe('s-2')
  expect(shared().usage.context.tokens).toBe(50_000)
  expect(shared().usage.breakdown).toBe(undefined)
  expect(shared().failed).toBe('session.usage.breakdown')
  // Not asked again each second.
  const asked = window.asked.length
  await clock.advance(5_000)
  expect(window.asked.length).toBe(asked)
})

test('keeps only the latest results', async ($, on) => {
  let list = Array.from({ length: 80 }, (_, i) => agent({ id: `a${i}` }))
  const { clock, shared } = engine(on, () => list)
  await $.session.start(START)
  for (const { id } of list) {
    await $.agent.report({ agentId: id, subagentType: 'x', provider: USER, status: 'completed', text: 'Done' })
  }
  list = []
  await clock.advance(1_000)
  expect(Object.keys(shared().agents).length).toBe(80)
  expect(Object.keys(shared().results).length).toBe(60)
})

test("an agent's last numbers are kept though it leaves the list before the next look", async ($, on) => {
  let list = [agent({ tokenCount: 0 })]
  const { clock, shared } = engine(on, () => list)
  await $.session.start(START)
  await clock.advance(1_000)
  list = [agent({ tokenCount: 52_000, cost: { usd: 0.5 } })]
  await $.turn.complete({ turnId: 't1', agentId: 'a1', reason: 'answer', answer: '', durationMs: 1 } as never)
  list = []
  await clock.advance(1_000)
  expect(shared().agents.a1.tokens).toBe(52_000)
  expect(shared().agents.a1.used.usd).toBe(0.5)
  expect(shared().agents.a1.status).toBe('completed')
})

/** Environments, and the folder written under; none where nothing is absolute for that system. */
const HOMES: [Record<string, string>, string | null][] = [
  [{ OS: 'Windows_NT', USERPROFILE: 'C:/home' }, 'C:/home'],
  [{ OS: 'Windows_NT', USERPROFILE: '\\\\server\\users\\me' }, '\\\\server\\users\\me'],
  // Windows says so by SystemRoot too, where OS is not passed on.
  [{ SystemRoot: 'C:\\Windows', USERPROFILE: 'C:/home' }, 'C:/home'],
  // Git Bash hands programs a Windows HOME, or a Unix-like one.
  [{ OS: 'Windows_NT', USERPROFILE: 'C:/home', HOME: 'C:/other' }, 'C:/home'],
  [{ OS: 'Windows_NT', USERPROFILE: 'C:/home', HOME: '/home/me' }, 'C:/home'],
  // Without USERPROFILE, as the app takes it too.
  [{ OS: 'Windows_NT', HOME: 'C:/home' }, 'C:/home'],
  // macOS and Linux.
  [{ HOME: '/Users/me' }, '/Users/me'],
  // WSL may be handed Windows' USERPROFILE as it is: in Linux that is no absolute path.
  [{ HOME: '/home/me', USERPROFILE: 'C:\\Users\\me' }, '/home/me'],
  [{ HOME: '/home/me', USERPROFILE: '/mnt/c/Users/me' }, '/home/me'],
  [{ HOME: '/home/me', SystemRoot: '/mnt/c/Windows' }, '/home/me'],
  [{ USERPROFILE: 'C:/home' }, null],
  [{ HOME: '', USERPROFILE: 'C:\\Users\\me' }, null],
  [{ HOME: 'me', USERPROFILE: '\\\\server\\users\\me' }, null],
  [{}, null],
  [{ USERPROFILE: '' }, null],
  [{ USERPROFILE: '/home/me' }, null],
  [{ OS: 'Windows_NT', USERPROFILE: 'me' }, null],
  [{ OS: 'Windows_NT', USERPROFILE: '\\me' }, null],
  [{ OS: 'Windows_NT', USERPROFILE: 'C:me' }, null],
  [{ HOME: 'C:/home' }, null],
  [{ OS: 'Windows_NT', HOME: '/home/me' }, null],
]

for (const [env, home] of HOMES) {
  test(`writes ${home === null ? 'and removes nothing' : `under ${home}`} with ${JSON.stringify(env)}`, async ($, on) => {
    const { clock, files, removed } = engine(on, () => [agent({})], undefined, undefined, env)
    await $.session.start(START)
    await $.prompt.submit({ text: 'private', wait: true, origin: { kind: 'sdk' } })
    await clock.advance(10_000)
    const written = [...files.keys()]
    await $.session.end({ reason: 'other', sessionId: 's-1', resume: { id: 's-1' } })
    expect(written.length).toBe(home === null ? 0 : 1)
    // The test's engine may resolve the path against its own drive.
    if (home !== null) expect(written[0]?.endsWith(`${home.replace(/\\/g, '/')}/.agent-map/sessions/s-1.json`)).toBe(true)
    expect(removed.length).toBe(home === null ? 0 : 1)
  })
}

test('a failing call leaves out only what it tells, and is named without its words', async ($, on) => {
  const { clock, shared, broken } = engine(on, () => [agent({})])
  broken.add('agent.list').add('session.usage').add('session.model').add('session.root')
  await $.session.start(START)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await clock.advance(9_000)
  expect(shared().sessionId).toBe('s-1')
  expect(shared().version).toBe('2.7.0')
  expect(shared().isBusy).toBe(true)
  expect(shared().failed).toBe('agent.list, session.usage, session.model, session.root')
  for (const key of ['agents', 'usage', 'model', 'cwd']) expect(key in shared()).toBe(false)
  // Unknown, not 'no'.
  expect(shared().isPartial).toBe(null)

  broken.clear()
  await clock.advance(1_000)
  expect('failed' in shared()).toBe(false)
  expect(shared().agents.a1.status).toBe('running')
  expect(shared().cwd).toBe('C:/work/shop')
  expect(shared().usage.usd).toBe(2)
  expect(shared().isPartial).toBe(true)

  // What was told before stays, and an agent not listed this time has not ended.
  broken.add('agent.list').add('session.root')
  await clock.advance(9_000)
  expect(shared().failed).toBe('agent.list, session.root')
  expect(shared().cwd).toBe('C:/work/shop')
  expect('agents' in shared()).toBe(false)
  broken.clear()
  await clock.advance(1_000)
  expect(shared().agents.a1.status).toBe('running')
})

test('the file is as the app reads it', async ($, on) => {
  const usage = [{ model: 'x', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }]
  const list = [agent({ effort: 'high', usage, cost: { usd: 0.5 }, parentId: 'a0' })]
  const { clock, shared, held, window, broken } = engine(on, () => list)
  window.limits = [{ kind: 'five_hour', percentUsed: 40, resetsAt: '2030-01-01T00:00:00Z' }]
  await $.session.start(START)
  await clock.advance(1_000)
  await $.prompt.submit({ text: 'Find the login bug', wait: true, origin: { kind: 'sdk' } })
  await $.agent.offer({ agent: 'Explore', description: 'Searches', source: 'built-in', provider: USER })
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', provider: USER, status: 'completed', text: 'Found it' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.state({ status: 'busy' })
  await step($)
  const running = caller($)({ tool: 'Bash', command: 'x', description: 'wait for it', agentId: 'a1' })
  await $.classic.PermissionRequest({ tool_name: 'Read', tool_input: { file_path: 'src/app.ts' }, agent_id: 'a1' })
  broken.add('session.root')
  await clock.advance(1_000)
  const file = shared()
  // The only part that is new on each run.
  file.calls.a1[0].id = 'toolu_1'
  expect(file).toEqual(fixture)
  held.forEach(done => done())
  await running
})

test('a brief failure to list the agents writes nothing, and a long one shares the rest in time', async ($, on) => {
  const { clock, shared, broken, window } = engine(on, () => [agent({})])
  await $.session.start(START)
  await clock.advance(4_000)
  const last = shared().updatedAt
  broken.add('agent.list')
  window.tokens = 60_000
  await clock.advance(8_000)
  expect(shared().updatedAt).toBe(last)
  expect(shared().agents.a1.status).toBe('running')
  expect('failed' in shared()).toBe(false)

  await clock.advance(1_000)
  expect('agents' in shared()).toBe(false)
  expect(shared().failed).toBe('agent.list')
  // The app calls a session stale after 15 seconds without a write (src-tauri/src/sessions.rs).
  expect(shared().updatedAt - last < 15_000).toBe(true)

  // Failures with a success between them are each brief.
  for (let i = 0; i < 3; i++) {
    broken.clear()
    await clock.advance(1_000)
    expect(shared().agents.a1.status).toBe('running')
    broken.add('agent.list')
    await clock.advance(7_000)
    expect('failed' in shared()).toBe(false)
  }
})
