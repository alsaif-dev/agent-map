// node --test ui/alerts.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const { alertsOf, SETTLE } = await import('./alerts.js')
const { sessionFrom } = await import('./model.js')

const run = (id, over = {}) => ({ id, kind: id, title: `Task of ${id}`, status: 'running', parentId: '', startTime: 0, endedAt: 0, ...over })
const done = (id, status = 'completed') => run(id, { status, endedAt: 1 })
const session = ({ agents = [], ...over } = {}) =>
  sessionFrom({ sessionId: 's', cwd: 'C:\\work\\shop', task: 'Fix it', isBusy: true, state: { status: 'busy' }, calls: {}, isPartial: false, ...over, agents: Object.fromEntries(agents.map(one => [one.id, one])) })
const ready = over => session({ isBusy: false, state: { status: 'idle' }, ...over })
const asks = session({ state: { status: 'waiting', waitingFor: 'input needed' } })

/** The titles told at each look, the looks a settling time apart. */
function watch(...looks) {
  let look = new Map()
  return looks.map((one, i) => {
    const result = alertsOf(look, [one].flat().filter(Boolean), i * SETTLE)
    look = result.look
    return result.events.map(event => event.title)
  })
}

test('the first look is a baseline', () => {
  assert.deepEqual(watch(asks), [[]])
  assert.deepEqual(watch(session({ agents: [done('a'), done('b', 'failed')] })), [[]])
  assert.deepEqual(watch(ready(), ready(), ready()), [[], [], []])
})

test('each event is told once, and a new question after an answered one tells again', () => {
  const needs = ['Claude needs you']
  assert.deepEqual(watch(session(), asks, asks, session(), asks), [[], needs, [], [], needs])
  const two = session({ agents: [done('a')] })
  assert.deepEqual(watch(session({ agents: [run('a')] }), two, two), [[], ['a finished'], []])
})

test('an agent that asks is told as that agent, not as Claude too', () => {
  const asking = session({ agents: [run('builder')], asking: { builder: { tool: 'Bash' } }, state: { status: 'waiting', waitingFor: 'worker request' } })
  assert.deepEqual(watch(session({ agents: [run('builder')] }), asking, asking), [[], ['builder needs you'], []])
})

test('agents that finish in one look are named together; failed ones apart, stopped ones not at all', () => {
  const before = session({ agents: [run('builder'), run('plugin:reviewer'), run('c'), run('d')] })
  const after = session({ agents: [done('builder'), done('plugin:reviewer'), done('c', 'failed'), done('d', 'killed')] })
  assert.deepEqual(watch(before, after)[1], ['builder and reviewer finished', 'c failed'])
  const { look } = alertsOf(new Map(), [before], 0)
  const [finished] = alertsOf(look, [after], 1).events
  assert.equal(finished.body, 'Task of builder · shop\nTask of plugin:reviewer · shop')
})

test('one first seen ended counts only if it is known when', () => {
  assert.deepEqual(watch(session(), session({ agents: [done('a')] }))[1], ['a finished'])
  assert.deepEqual(watch(session(), session({ agents: [run('a', { status: 'completed' })] }))[1], [])
})

test('a stale or vanished session tells nothing, and coming back repeats nothing', () => {
  const two = session({ agents: [done('a')] })
  const stale = session({ agents: [done('a'), done('b')], isStale: true })
  assert.deepEqual(watch(session({ agents: [run('a')] }), two, stale, two), [[], ['a finished'], [], []])
  assert.deepEqual(watch(asks, session({ isStale: true }), asks), [[], [], []])
  assert.deepEqual(watch(session(), undefined, asks), [[], [], []])
})

test('Claude is done only from work to a Ready that holds', () => {
  const isDone = ['Claude is done']
  assert.deepEqual(watch(session(), ready(), ready(), ready()), [[], [], isDone, []])
  // Between handing work over and its end there is nothing to tell.
  const waits = session({ isBusy: false, agents: [run('a')] })
  assert.deepEqual(watch(session(), waits, waits), [[], [], []])
  assert.deepEqual(watch(waits, ready({ agents: [done('a')] }), ready({ agents: [done('a')] })), [[], ['a finished'], isDone])
  // A moment of Ready before it takes up a result is not the end.
  assert.deepEqual(watch(waits, ready(), session(), session()), [[], [], [], []])
  assert.deepEqual(watch(asks, ready(), ready()), [[], [], []])
})

test("a hidden agent's question is told as Claude needing you", () => {
  const hidden = 'feature-dev:code-architect'
  const asking = session({ agents: [run(hidden)], asking: { [hidden]: { tool: 'Bash' } }, state: { status: 'waiting', waitingFor: 'worker request' } })
  assert.deepEqual(watch(session({ agents: [run(hidden)] }), asking, asking), [[], ['Claude needs you'], []])
})

test('one session that cannot be told of does not stop the others', () => {
  const broken = { ...session(), sessionId: 'b', runs: null }
  assert.deepEqual(watch([broken, session()], [broken, asks]), [[], ['Claude needs you']])
})
