// node --test ui/model.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'

// What an earlier look remembered of this agent.
const SEEN = JSON.stringify({ tester: { model: 'claude-sonnet-5-6', effort: 'low', at: 1 } })
globalThis.localStorage = { getItem: key => (key === 'seen' ? SEEN : null), setItem: () => {} }
const { folderName, projectName, tabName, miniOf, claudeOf, claudeShare, contextOf, groupsOf, metersOf, sessionFrom, tokensOf, isShown, offeredPlugins, setShown, settlePlugins } = await import('./model.js')
const { cleanSession } = await import('./clean.js')
const { alertsOf } = await import('./alerts.js')
const { emptyHistory, record } = await import('./history.js')

const run = (id, over = {}) => ({ id, kind: id, title: id, status: 'running', parentId: '', startTime: 0, endedAt: 0, ...over })
const session = (over = {}) =>
  sessionFrom({ isBusy: true, state: { status: 'busy' }, calls: {}, isPartial: false, ...over, agents: Object.fromEntries((over.agents ?? []).map(one => [one.id, one])) })
const call = (tool, detail = '') => ({ tool, detail })
const agentIn = (it, id) => groupsOf(it, 0).flatMap(group => group.agents).find(one => one.id === id)

test('Claude is working, thinking, waiting for agents or for the person, or ready', () => {
  const said = over => {
    const { state, action } = claudeOf(session(over))
    return [state, action]
  }
  assert.deepEqual(said({}), ['Working', 'Thinking'])
  assert.deepEqual(said({ calls: { '': [call('Read', 'C:\\a\\b.ts'), call('Grep')] } }), ['Working', 'Reading b.ts, Searching the code'])
  // It holds its turn for them.
  const agents = [run('builder'), run('reviewer'), run('Explore', { parentId: 'builder' })]
  assert.deepEqual(said({ agents, calls: { '': [call('Agent'), call('Agent')] } }), ['Waiting for 2 agents', 'Waiting for builder and reviewer to finish'])
  // Its turn is over, and they work on.
  assert.deepEqual(said({ agents: [run('builder')], isBusy: false }), ['Waiting for builder', 'Waiting for builder to finish'])
  // It works on beside them.
  assert.deepEqual(said({ agents, calls: { '': [call('Agent'), call('Write', 'x.md')] } })[0], 'Working')
  assert.deepEqual(said({ agents })[1], 'Thinking')
  assert.deepEqual(said({ state: { status: 'waiting', waitingFor: 'permission prompt' } }), ['Needs you', 'Waiting for your approval'])
  assert.deepEqual(said({ isBusy: false, state: { status: 'idle' } }), ['Ready', ''])
  assert.equal(said({ isStale: true })[0], 'Not responding')
})

test('an agent waits for its own agents, and its line stands still meanwhile', () => {
  const it = session({ agents: [run('builder'), run('Explore', { parentId: 'builder' })], calls: { builder: [call('Agent')] } })
  assert.equal(agentIn(it, 'builder').state, 'Waiting for Explore 0:00')
  assert.deepEqual(agentIn(it, 'builder').from, [{ kind: undefined, isMoving: false }])
  assert.deepEqual(agentIn(it, 'Explore').from, [{ kind: 'builder', isMoving: true }])
  assert.equal(agentIn(it, 'Explore').action, 'Thinking')
})

test('a hidden agent is not listed, but is waited for', () => {
  const it = session({ isBusy: false, agents: [run('feature-dev:code-architect')] })
  assert.equal(claudeOf(it).state, 'Waiting for code-architect')
  assert.deepEqual(groupsOf(it, 0), [])
})

test('usage is shared out by price, and the newest limit is taken from any session', () => {
  const used = { input: 1, cached: 1, output: 1, usd: 1 }
  const limit = (percentUsed, resetsAt) => ({ kind: 'five_hour', percentUsed, resetsAt })
  const it = session({
    agents: [run('a', { used, tokens: 60_000, window: 200_000 }), run('b', { used, tokens: 10 })],
    usage: { usd: 4, context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [limit(20, '2026-01-01T10:00:00Z')] },
  })
  const other = session({ usage: { rateLimits: [limit(35, '2026-01-01T10:00:00Z'), limit(99, '2026-01-01T05:00:00Z')] } })
  assert.equal(agentIn(it, 'a').share, 25)
  assert.equal(agentIn(it, 'a').context, 30)
  assert.equal(claudeShare(it), 50)
  const meters = metersOf(it, [it, other], Date.parse('2026-01-01T08:00:00Z'))
  assert.deepEqual(meters.map(one => [one.name, one.percent]), [['5-hour limit', 35]])
})

const said = it => {
  const { state, action } = claudeOf(it)
  return [state, action]
}

test("an asking agent needs the person, and is not said to run its command", () => {
  const it = session({
    agents: [run('builder', { startTime: 0 }), run('builder2', { kind: 'builder', startTime: 1 })],
    calls: { builder2: [call('Bash', 'Push it')] },
    asking: { builder2: { tool: 'Bash', detail: 'Push it' } },
  })
  const box = agentIn(it, 'builder')
  assert.deepEqual([box.state, box.action], ['2 at once, Needs you 0:00', 'Waiting for your approval'])
  assert.equal(box.active[0].now.isWorking, false)
})

test('only the agents a call holds for are named', () => {
  const long = `${'x'.repeat(79)}\u{1F600} and more`
  const agents = [run('builder', { title: 'Build' }), run('reviewer', { title: [...long].slice(0, 80).join('') })]
  assert.equal(said(session({ agents, calls: { '': [call('Agent', long)] } }))[0], 'Waiting for reviewer')
  assert.equal(said(session({ agents, calls: { '': [call('Agent', 'Build'), call('Agent', long)] } }))[0], 'Waiting for 2 agents')
  assert.deepEqual(said(session({ agents, calls: { '': [call('Agent', 'Not listed yet')] } })), ['Waiting for an agent', ''])
  assert.equal(said(session({ agents, calls: { '': [call('Agent')] } }))[0], 'Waiting for 2 agents')
  // With the turn and more than the wait, it works.
  assert.deepEqual(said(session({ agents, calls: { '': [call('Agent', 'Build'), call('Grep')] } })), [
    'Working',
    'Starting agent: Build, Searching the code',
  ])
})

test('an idle teammate is not waited for', () => {
  const agents = [run('mate', { status: 'idle' })]
  const it = session({ isBusy: false, state: { status: 'idle' }, agents })
  assert.equal(claudeOf(it).state, 'Ready')
  assert.equal(agentIn(it, 'mate').state, 'Idle 0:00')
  assert.equal(agentIn(it, 'mate').from[0].isMoving, false)
  assert.equal(claudeOf(session({ isBusy: null, agents })).state, 'Working')
  assert.equal(claudeOf(session({ agents, calls: { '': [call('Agent')] } })).state, 'Waiting for an agent')
})

test('busy without a turn is background work, unless no turn was heard of', () => {
  assert.deepEqual(said(session({ isBusy: false })), ['Waiting for background work', ''])
  assert.deepEqual(said(session({ isBusy: null })), ['Working', 'Thinking'])
  assert.equal(claudeOf(session({ isBusy: null, state: { status: 'idle' } })).state, 'Ready')
})

test('busy with only an agent of an agent running is not ready', () => {
  const agents = [run('builder', { status: 'completed' }), run('Explore', { parentId: 'builder' })]
  for (const isBusy of [false, null]) assert.deepEqual(said(session({ isBusy, agents })), ['Waiting for background work', ''])
  assert.equal(claudeOf(session({ isBusy: false, state: { status: 'idle' }, agents })).state, 'Ready')
})

test("an older mod's false says only that no turn was heard of", () => {
  assert.deepEqual(said(session({ isBusy: false, isPartial: undefined, calls: undefined })), ['Working', ''])
})

test('an older mod tells no calls, so nothing is said of them', () => {
  const it = session({ calls: undefined, agents: [run('builder')] })
  assert.deepEqual(said(it), ['Working', ''])
  assert.equal(agentIn(it, 'builder').action, '')
})

test("Claude's share is hidden when not all usage is known", () => {
  assert.equal(claudeShare(session({ usage: { usd: 4 }, isPartial: true })), 0)
  assert.equal(claudeShare(session({ usage: { usd: 4 }, isPartial: false })), 100)
  assert.equal(claudeShare(session({ usage: { usd: 4 }, isPartial: false, failed: 'agent.list' })), 0)
})

test('no context before the first tokens', () => {
  assert.equal(agentIn(session({ agents: [run('a', { tokens: 0, window: 200_000 })] }), 'a').context, undefined)
})

test('an unknown end is last and never fresh', () => {
  const done = (id, endedAt) => run(id, { kind: 'a', status: 'completed', endedAt })
  const unknown = agentIn(session({ agents: [done('old', 0)] }), 'a')
  assert.deepEqual([unknown.state, unknown.task], ['Offline', 'Last: old'])
  const both = agentIn(session({ agents: [done('old', 0), done('known', 5)] }), 'a')
  assert.deepEqual([both.state, both.task, both.past.map(one => one.id)], ['Done', 'Last: known', ['known', 'old']])
})

test("an offline agent with no effort set takes the session's over its last", () => {
  const of = (effort, set = {}) =>
    agentIn(session({ effort, roster: { tester: { name: 'tester', source: 'user' } }, settings: { tester: { model: 'sonnet', ...set } } }), 'tester').model
  assert.equal(of('high'), 'Sonnet 5.6 high')
  assert.equal(of(''), 'Sonnet 5.6 low')
  assert.equal(of('high', { effort: 'max' }), 'Sonnet 5.6 max')
})

test('the 5-hour limit counts down to its reset, the others say when', () => {
  const reset = Date.parse('2026-01-01T10:00:00Z')
  const meter = (left, kind = 'five_hour', resetsAt = new Date(reset).toISOString()) => {
    const it = session({ usage: { rateLimits: [{ kind, percentUsed: 1, resetsAt }] } })
    return metersOf(it, [it], reset - left)[0]
  }
  assert.deepEqual([meter(5_025_000).note, meter(5_025_000).isTimer], ['resets in 1:23:45', true])
  assert.equal(meter(754_000).note, 'resets in 12:34')
  assert.equal(meter(1_000).note, 'resets in 0:01')
  assert.equal(meter(1).note, 'resets in 0:01')
  assert.equal(meter(0), undefined)
  for (const kind of ['seven_day', 'spend_limit']) {
    assert.match(meter(60_000, kind).note, /^resets (?!in )/)
    assert.equal('isTimer' in meter(60_000, kind), false)
  }
  const unknown = meter(0, 'five_hour', '')
  assert.deepEqual([unknown.note, 'isTimer' in unknown], ['', false])
})

const measured = (over = {}) =>
  session({
    usage: {
      context: { tokens: 50_000, window: 1_000_000, percent: 5 },
      breakdown: { parts: [], total: 283_900, max: 400_000, source: 'experiment', isOn: true, ...over },
    },
  })

test('the context is grouped as the desktop app has it', () => {
  const part = (id, tokens) => ({ id, tokens })
  const it = contextOf(
    measured({
      parts: [
        part('messages', 12_300),
        part('system_prompt', 3_000),
        part('system_tools', 1_000),
        part('something_new', 400),
        part('memory_files', 2_000),
        part('custom_agents', 2_000),
        part('mcp_tools', 0),
      ],
    }),
  )
  assert.deepEqual([it.percent, it.used, it.compactAt], [71, '283.9K / 400K', 'Auto (400K)'])
  assert.deepEqual(it.parts.map(one => [one.id, one.name, one.note]), [
    ['system', 'System', 'System: 4.4K tokens'],
    ['memory', 'Memory and agents', 'Memory and agents: 4K tokens'],
    ['messages', 'Messages', 'Messages: 12.3K tokens'],
  ])
  assert.equal(it.parts[0].share.toFixed(2), '1.10')
})

test('parts over the window fill the bar and no more', () => {
  const it = contextOf(measured({ total: 500_000, parts: [{ id: 'messages', tokens: 300_000 }, { id: 'skills', tokens: 200_000 }] }))
  assert.deepEqual([it.percent, it.parts.map(one => [one.id, one.share])], [125, [['skills', 40], ['messages', 60]]])
})

test('the compact point is off, chosen or Auto', () => {
  assert.equal(contextOf(measured({ isOn: false })).compactAt, 'Off')
  for (const source of ['settings', 'env']) assert.equal(contextOf(measured({ source })).compactAt, '400K')
  assert.equal(contextOf(measured({ source: 'auto', max: 1_000_000 })).compactAt, 'Auto (1M)')
})

test('without a breakdown the context has no percentage', () => {
  const older = session({ usage: { context: { tokens: 50_000, window: 200_000, percent: 25 } } })
  assert.deepEqual(contextOf(older), { used: '50k tokens used', compactAt: 'Not known', parts: [] })
  assert.equal(contextOf(session()).used, 'No reading yet')
  assert.deepEqual(metersOf(older, [older], 0), [])
})

test('tokens are short', () => {
  assert.deepEqual([950, 76_300, 999_600, 1_240_000].map(tokensOf), ['950', '76k', '1M', '1.2M'])
})

test('a tab is named after its folder, and a temporary folder says there is none', () => {
  assert.equal(folderName('C:\\Users\\me\\shop'), 'shop')
  assert.equal(folderName('C:\\x\\scratch-workspaces\\a\\b\\scratch-2026-12-22-19cccf'), 'No folder')
  assert.equal(folderName('C:\\work\\scratch-pad'), 'scratch-pad')
})

test('a tab told a name has it, and its project is still the folder', () => {
  // Told only where the folder's name does not tell the open sessions apart.
  const shop = 'C:\\Users\\me\\shop'
  assert.equal(tabName({ cwd: shop, title: ' General Things ' }), 'General Things')
  assert.equal(projectName({ cwd: shop, title: 'General Things' }), 'shop')
  for (const title of [undefined, ' ']) assert.equal(tabName({ cwd: shop, title }), 'shop')
})

test('a session with no folder is named as in the sidebar, where it has a name there', () => {
  const cwd = 'C:\\x\\scratch-workspaces\\a\\b\\scratch-2026-12-22-19cccf'
  for (const nameIt of [tabName, projectName]) assert.equal(nameIt({ cwd, title: ' Agents system study ' }), 'Agents system study')
  assert.equal(tabName({ cwd }), 'No folder')
  assert.equal(tabName({ cwd, title: '  ' }), 'No folder')
})

test('an agent whose file is new is listed, and one whose file is gone is not', () => {
  const roster = ['builder', 'old'].map(name => ({ name, source: 'userSettings', description: '' }))
  roster.push({ name: 'Plan', source: 'built-in', description: '' })
  const names = settings => session({ roster, settings }).roster.map(one => one.name)
  const file = { model: '', effort: '', description: 'New' }
  assert.deepEqual(names({ builder: file, fresh: file, note: { ...file, description: '' } }), ['builder', 'fresh', 'Plan'])
  assert.equal(agentIn(session({ roster, settings: { fresh: file } }), 'fresh').isOnline, false)
  // Files that cannot be read take nothing away.
  assert.deepEqual(names({}), ['builder', 'old', 'Plan'])
})

test('the mini view lists the sessions at work, with their agents at work and who needs you', () => {
  const busy = session({ sessionId: 'a', cwd: 'C:\\work\\shop', agents: [run('builder'), run('reviewer', { status: 'completed' })], asking: { builder: {} } })
  const ready = session({ sessionId: 'b', isBusy: false, state: { status: 'idle' } })
  assert.deepEqual(miniOf([busy, ready], 61_000), [
    { id: 'a', name: 'shop', state: 'Working', needsYou: false, agents: [{ name: 'builder', state: 'Needs you 1:01', needsYou: true }] },
  ])
  assert.deepEqual(miniOf([ready], 0), [])
})

test('the mini view keeps a ready session that still has an agent at work, not one with an idle teammate', () => {
  const over = { isBusy: false, state: { status: 'idle' } }
  // Started by an agent that has ended, so Claude waits for nothing.
  const left = session({ ...over, sessionId: 'a', agents: [run('builder', { status: 'completed' }), run('Explore', { parentId: 'builder' })] })
  const idle = session({ ...over, sessionId: 'b', agents: [run('reviewer', { status: 'idle' })] })
  assert.deepEqual(miniOf([left, idle], 0).map(one => [one.id, one.state, one.agents.map(agent => agent.name)]), [['a', 'Ready', ['Explore']]])
})

// A file the mod did not write well must never stop the page: every field, with every wrong type.
const FULL = {
  sessionId: 's', startedAt: 1, updatedAt: 2, isStale: false, title: 'A title', cwd: 'C:\\x\\scratch-workspaces\\a\\b\\scratch-1-2',
  model: 'claude-opus-5-6', effort: 'high', task: 'Do it', isBusy: true, isPartial: false,
  state: { status: 'waiting', waitingFor: 'input needed' },
  usage: {
    usd: 2,
    context: { tokens: 5 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 5, resetsAt: '2099-01-01T00:00:00Z' }],
    breakdown: { parts: [{ id: 'skills', tokens: 3 }], total: 3, max: 10, source: 'env', isOn: true },
  },
  agents: {
    r: { id: 'r', kind: 'builder', title: 't', status: 'running', model: 'claude-sonnet-5-6', effort: 'low', parentId: '', startTime: 1, endedAt: 0, tokens: 2, window: 9, used: { input: 3, cached: 4, output: 5, usd: 1 } },
  },
  roster: { builder: { name: 'builder', source: 'userSettings', description: 'd' } },
  calls: { '': [{ id: 'c', tool: 'Agent', detail: 't' }], r: [{ id: 'd', tool: 'Read', detail: 'a.js' }] },
  asking: { r: { tool: 'Bash', detail: 'x' } },
  results: { r: 'done' },
  settings: { builder: { model: 'opus', effort: 'max', description: 'd' } },
}

function paths(value, at = []) {
  if (typeof value !== 'object') return [at]
  return [...(at.length ? [at] : []), ...Object.entries(value).flatMap(([key, one]) => paths(one, [...at, key]))]
}

test('a well-formed session comes through as it was', () => {
  const at = (value, path) => path.reduce((one, key) => one?.[key], value)
  const clean = cleanSession(structuredClone(FULL))
  // The roster is made a list, and a call's id is not used.
  const isKept = path => typeof at(FULL, path) !== 'object' && path[0] !== 'roster' && !(path[0] === 'calls' && path.at(-1) === 'id')
  for (const path of paths(FULL).filter(isKept)) assert.equal(at(clean, path), at(FULL, path), path.join('.'))
  assert.deepEqual(clean.roster, Object.values(FULL.roster))
})

/** All that the page works out from the sessions. */
function everything(raw) {
  const it = sessionFrom(raw)
  claudeOf(it)
  tabName(it)
  claudeShare(it)
  contextOf(it)
  metersOf(it, [it], 10)
  for (const agent of groupsOf(it, 10).flatMap(group => group.agents)) {
    for (const value of [agent.name, agent.about, agent.model, agent.state, agent.task, agent.action, agent.tokens]) assert.equal(typeof value, 'string')
    for (const run of agent.past) assert.equal(typeof run.result, 'string')
  }
  miniOf([it], 10)
  const { look } = alertsOf(new Map(), [it], 10)
  alertsOf(look, [it], 10_000)
  const history = record(emptyHistory(0), [it], 10)
  assert.ok(!JSON.stringify(history).includes('null'), 'nothing unknown is recorded')
  return it
}

test('every field of a session with a wrong type reads as its default', () => {
  everything(structuredClone(FULL))
  for (const path of paths(FULL)) {
    if (path[0] === 'sessionId') continue
    for (const wrong of [null, 12345, 'text', true, [], [1], [null], {}, { a: 1 }]) {
      const raw = structuredClone(FULL)
      path.slice(0, -1).reduce((at, key) => at[key], raw)[path.at(-1)] = wrong
      assert.doesNotThrow(() => everything(raw), `${path.join('.')} = ${JSON.stringify(wrong)}`)
    }
  }
})

test('a wrong type is read as the field left out', () => {
  const it = session({ cwd: 12345, title: 7, model: {}, task: null, usage: { usd: '3', rateLimits: {} }, roster: [1], agents: undefined, calls: 4 })
  assert.deepEqual([it.cwd, it.title, it.model, it.task, it.usage.usd, it.usage.rateLimits, it.roster, it.calls], ['', undefined, '', '', undefined, [], [], undefined])
})

// Last: these change what the others above are read with.
test('which plugins are shown is picked, and offered ones are listed', () => {
  const names = () => groupsOf(session({ roster: { a: { name: 'feature-dev:x', source: 'plugin' }, b: { name: 'other:y', source: 'plugin' } } }), 0).flatMap(group => group.agents.map(one => one.id))
  // What was kept from an earlier look says this install is not new.
  settlePlugins(false)
  assert.deepEqual(names(), ['other:y'])
  setShown('feature-dev', true)
  assert.deepEqual(names(), ['feature-dev:x', 'other:y'])
  assert.ok(offeredPlugins().includes('feature-dev') && offeredPlugins().includes('other'))
  setShown('other', false)
  assert.deepEqual(names(), ['feature-dev:x'])
  assert.equal(isShown('other:y'), false)
  setShown('other', true)
  assert.deepEqual(names(), ['feature-dev:x', 'other:y'])
})

test('an install that ran an earlier version keeps the three plugins hidden, and a choice stays', async () => {
  const kept = new Map()
  globalThis.localStorage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value)) }
  const earlier = await import('./model.js?earlier')
  earlier.settlePlugins(true)
  assert.equal(earlier.isShown('feature-dev:x'), false)
  assert.equal(earlier.isShown('other:y'), true)
  earlier.setShown('feature-dev', true)
  earlier.settlePlugins(true)
  assert.equal((await import('./model.js?again')).isShown('feature-dev:x'), true)

  kept.clear()
  const fresh = await import('./model.js?fresh')
  fresh.settlePlugins(false)
  assert.equal(fresh.isShown('feature-dev:x'), true)

  // Also without a history, where the map has kept what it saw.
  kept.clear()
  kept.set('seen', '{}')
  const damaged = await import('./model.js?damaged')
  damaged.settlePlugins(false)
  assert.equal(damaged.isShown('claude-security:x'), false)
})

test('a damaged saved list of plugins stops nothing and counts as none', async () => {
  const kept = new Map()
  globalThis.localStorage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value)) }
  let n = 0
  for (const damaged of ['[1,null]', '{"a":1}', '"feature-dev"', 'null', '[', '["x",2]']) {
    for (const isOld of [false, true]) {
      kept.clear()
      kept.set('plugins', '[1,null,"other"]')
      kept.set('hiddenPlugins', damaged)
      const it = await import(`./model.js?damaged-list-${n++}`)
      assert.deepEqual(it.offeredPlugins(), ['other'])
      it.settlePlugins(isOld)
      assert.deepEqual([it.isShown('feature-dev:x'), it.isShown('x:y')], [!isOld, true], damaged)
      assert.equal(kept.get('hiddenPlugins'), JSON.stringify(isOld ? ['claude-security', 'pr-review-toolkit', 'feature-dev'] : []))
    }
  }
})
