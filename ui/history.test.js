// node --test ui/history.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const { additions, dayOf, emptyHistory, record, summaryOf } = await import('./history.js')
const { sessionFrom } = await import('./model.js')

const NOW = new Date(2026, 11, 22, 12).getTime()
const DAY = 86_400_000
const run = (id, usd, tokens = 0, kind = id) => ({ id, kind, status: 'running', startTime: 0, used: { input: 1, cached: 1, output: 1, usd }, tokens })
const session = (usd, runs = [], over = {}) =>
  sessionFrom({ sessionId: 's', cwd: 'C:\\work\\shop', startedAt: NOW, isPartial: false, usage: { usd }, ...over, agents: Object.fromEntries(runs.map(one => [one.id, one])) })

/** Records the looks one after another, from a history begun at NOW. */
const after = (...looks) => looks.reduce((history, one) => record(history, [one].flat(), NOW), emptyHistory(NOW))
const today = history =>
  Object.fromEntries(summaryOf(history, { period: 1, project: '' }, NOW).who.map(one => [one.name, [Number(one.usd.toFixed(6)), one.tokens]]))

test("Claude's part is what the agents did not use, and only agents have tokens", () => {
  assert.deepEqual(today(after(session(10, [run('builder', 6, 500), run('b2', 1, 100, 'builder')]))), { builder: [7, 600], Claude: [3, 0] })
})

test('the same totals seen twice add nothing, and growth adds the difference', () => {
  const one = after(session(10, [run('builder', 6, 500)]))
  assert.equal(record(one, [session(10, [run('builder', 6, 500)])], NOW + 1000), one)
  assert.deepEqual(today(record(one, [session(15, [run('builder', 8, 700)])], NOW)), { builder: [8, 700], Claude: [7, 0] })
})

test('a total that went down after a new start was started again, so all of it is new', () => {
  assert.deepEqual(today(after(session(10, [run('builder', 6, 500)]), session(2, [run('x', 1, 50)], { startedAt: NOW + 1 }))), { builder: [6, 500], x: [1, 50], Claude: [5, 0] })
})

test('a price told late is not counted twice', () => {
  // The agent's price is ahead of the total for a moment, then the total catches up.
  assert.deepEqual(today(after(session(10, [run('a', 6)]), session(10, [run('a', 9)]), session(13, [run('a', 9)]))), { a: [9, 0], Claude: [4, 0] })
})

test('tokens that shrink on compaction add nothing', () => {
  assert.deepEqual(today(after(session(1, [run('a', 1, 900)]), session(2, [run('a', 2, 100)]))), { a: [2, 900] })
})

test('a session begun before the counting is a baseline, so nothing old is counted', () => {
  const old = usd => session(usd, [run('a', usd / 2, usd)], { startedAt: NOW - DAY })
  assert.deepEqual(today(after(old(10))), {})
  assert.deepEqual(today(after(old(10), old(12))), { a: [1, 2], Claude: [1, 0] })
})

test('opening the app again counts nothing twice', () => {
  const kept = JSON.parse(JSON.stringify(after(session(10, [run('a', 4)]))))
  assert.equal(record(kept, [session(10, [run('a', 4)])], NOW + 1000), kept)
})

test('hidden agents are one row, and no usage is skipped', () => {
  const hidden = run('h', 2, 10, 'feature-dev:code-architect')
  const partial = (usd, runs) => session(usd, runs, { isPartial: true })
  assert.deepEqual(today(after(partial(0, []), partial(5, [hidden]))), { Claude: [3, 0], 'Other agents': [2, 10] })
  assert.equal(additions({}, 0, [session(undefined, [hidden]), session(5, [], { isPartial: null })], NOW).added.length, 0)
})

test('sessions that share a folder count to one project, whatever their tabs are called', () => {
  const history = after([session(10), session(4, [], { sessionId: 'n', title: 'General Things' })])
  assert.deepEqual(summaryOf(history, { period: 1, project: '' }, NOW).projects, ['shop'])
})

test('usage goes to the day it was seen and to its project, and old days go', () => {
  let history = record(emptyHistory(NOW), [session(10)], NOW)
  history = record(history, [session(14), session(1, [run('a', 1)], { sessionId: 'n', cwd: 'C:\\x\\scratch-workspaces\\y\\scratch-2026', title: 'A chat' })], NOW + DAY)
  const all = summaryOf(history, { period: 7, project: '' }, NOW + DAY)
  assert.deepEqual(all.projects, ['A chat', 'shop'])
  assert.deepEqual(all.bars.slice(-2).map(bar => [bar.day, bar.claude, bar.agents]), [[dayOf(NOW), 10, 0], [dayOf(NOW + DAY), 4, 1]])
  // Days before the counting began take no room.
  assert.equal(all.bars.length, 2)
  assert.equal(summaryOf(history, { period: 30, project: 'shop' }, NOW + DAY).total, 14)
  assert.equal(summaryOf(history, { period: 1, project: 'A chat' }, NOW + DAY).agentShare, 100)
  const later = record(history, [], NOW + 366 * DAY)
  assert.deepEqual(Object.keys(later.days), [dayOf(NOW + DAY)])
  assert.deepEqual(later.seen, {})
})

/** The session as `claude --resume` leaves it: its whole total back, a new start, and no agents. */
const resumed = (usd, runs = []) => session(usd, runs, { startedAt: NOW + 10, isPartial: true })

test('a resumed session adds only what is used after it, also with the app opened again in between', () => {
  const first = after(session(0.0208, [run('a', 0.0032, 100)]))
  let history = JSON.parse(JSON.stringify(first))
  history = record(history, [resumed(0.0208)], NOW)
  assert.deepEqual(today(history), today(first))
  history = record(history, [resumed(0.0228, [run('a', 0.0005, 100)])], NOW)
  assert.deepEqual(today(history), { a: [0.0037, 100], Claude: [0.0191, 0] })
  history = record(JSON.parse(JSON.stringify(history)), [resumed(0.0228, [run('a', 0.0005, 100)])], NOW + 1000)
  assert.deepEqual(today(history), { a: [0.0037, 100], Claude: [0.0191, 0] })
})

test('of a session first seen resumed, only its agents count and the rest of its total is a baseline', () => {
  assert.deepEqual(today(after(resumed(0.0208))), {})
  assert.deepEqual(today(after(resumed(0.0208), resumed(0.0228, [run('a', 0.0005, 100)]))), { a: [0.0005, 100], Claude: [0.0015, 0] })
  assert.deepEqual(today(after(resumed(0.0228, [run('a', 0.0005, 100)]))), { a: [0.0005, 100] })
})

test('one id written by two processes is not counted over and over', () => {
  const one = usd => session(usd, [run('a', usd / 2)])
  const other = usd => resumed(usd)
  const history = after(one(10), other(8), one(10), other(8), one(10))
  assert.deepEqual(today(history), { a: [5, 0], Claude: [5, 0] })
  // Without a new start, a lower total is an older one and nothing is started again.
  assert.deepEqual(today(after(one(10), one(8), one(10))), { a: [5, 0], Claude: [5, 0] })
})

test('an odd entry in a saved history is left out, and the good ones are kept', () => {
  const good = after(session(10, [run('builder', 6, 500)]))
  const day = dayOf(NOW)
  const bad = structuredClone(good)
  Object.assign(bad.seen, { x: null, y: 5, z: {}, w: { at: NOW, runs: { a: null } } })
  Object.assign(bad.days, { 'not a day': null, [dayOf(NOW - DAY)]: 7 })
  Object.assign(bad.days[day], { odd: null, shop2: { builder: null, tester: { usd: 'x', tokens: 1 } } })
  const next = record(bad, [session(15, [run('builder', 8, 700)])], NOW)
  assert.deepEqual(today(next), { builder: [8, 700], Claude: [7, 0] })
  assert.deepEqual(Object.keys(next.seen), ['s'])
  assert.deepEqual(today(bad), { builder: [6, 500], Claude: [4, 0] })
})

test('one session that cannot be counted does not stop the others', () => {
  const broken = { ...session(3), sessionId: 'b', runs: null }
  assert.deepEqual(today(record(emptyHistory(NOW), [broken, session(10)], NOW)), { Claude: [10, 0] })
})

test('after a restart only the growth across it is not known; what follows is Claude\'s', () => {
  const history = after(session(10), resumed(12), resumed(15), resumed(19, [run('a', 1, 100)]))
  assert.deepEqual(today(history), { Claude: [16, 0], 'Not known': [2, 0], a: [1, 100] })
  // And again at the next restart, also one first seen after the app was closed.
  const again = session(25, [], { startedAt: NOW + 20, isPartial: true })
  assert.deepEqual(today(record(JSON.parse(JSON.stringify(history)), [again], NOW + 1)), { Claude: [16, 0], 'Not known': [8, 0], a: [1, 100] })
})

test('the days shown start where the counting did, within the period', () => {
  const history = record(emptyHistory(NOW - 40 * DAY), [], NOW)
  const bars = (saved, period) => summaryOf(saved, { period, project: '' }, NOW).bars
  assert.equal(bars(history, 30).length, 30)
  assert.equal(bars(emptyHistory(NOW - 4 * DAY), 30).length, 5)
  assert.equal(bars(emptyHistory(NOW - 4 * DAY), 1).length, 1)
  assert.deepEqual(bars(emptyHistory(NOW), 7).map(bar => bar.day), [dayOf(NOW)])
  // A day kept from before the time it says counting began is still shown.
  const older = { ...emptyHistory(NOW), days: { [dayOf(NOW - 2 * DAY)]: { shop: { '': { usd: 1, tokens: 0 } } } } }
  assert.equal(bars(older, 7).length, 3)
  // The clock set back to before counting began.
  assert.deepEqual(bars(emptyHistory(NOW + 3 * DAY), 7).map(bar => bar.day), [dayOf(NOW)])
})

test("where the agents could not be read, what is used is not said to be Claude's", () => {
  assert.deepEqual(today(after(session(10, [], { failed: 'agent.list' }))), { 'Not known': [10, 0] })
  assert.deepEqual(today(after(session(10, [], { failed: 'session.root' }))), { Claude: [10, 0] })
})

test("a session with no folder is not counted before its name is read", () => {
  const unnamed = session(10, [], { cwd: 'C:\\x\\scratch-workspaces\\a\\b\\scratch-2026-12-22-1', isUnnamed: true })
  assert.deepEqual(today(after(unnamed)), {})
})

const spent = history => Number(Object.values(today(history)).reduce((sum, [usd]) => sum + usd, 0).toFixed(6))

test('what was used while the agents were untold is not counted again when they are back', () => {
  const untold = usd => session(usd, [], { failed: 'agent.list' })
  const long = [session(10, [run('a', 5)]), untold(13), session(13, [run('a', 8, 70)])]
  assert.deepEqual(today(after(...long)), { a: [5, 70], Claude: [5, 0], 'Not known': [3, 0] })
  // Part of it was Claude's; and what follows is counted as usual.
  assert.equal(spent(after(session(10, [run('a', 5)]), untold(13), session(13, [run('a', 6)]))), 13)
  assert.equal(spent(after(session(10, [run('a', 5)]), untold(13), session(13, [run('a', 8)]), session(20, [run('a', 10)]))), 20)
  // Also where the app's first look falls in the failure, and with the app opened again in between.
  assert.equal(spent(after(untold(10), JSON.parse(JSON.stringify(session(10, [run('a', 5)]))))), 10)
  const reopened = JSON.parse(JSON.stringify(after(untold(10), untold(12))))
  assert.equal(spent(record(reopened, [session(12, [run('a', 8)])], NOW)), 12)
  // Of a resumed one first seen in the failure nothing was counted, so all of the agents' is new.
  const resumed = (usd, runs, over) => session(usd, runs, { isPartial: true, ...over })
  assert.deepEqual(today(after(resumed(10, [], { failed: 'agent.list' }), resumed(10, [run('a', 4)]))), { a: [4, 0] })
  // Nothing from before the counting comes back with the agents.
  const old = (usd, runs, over) => session(usd, runs, { startedAt: NOW - DAY, isPartial: true, ...over })
  assert.equal(spent(after(old(10, [], { failed: 'agent.list' }), old(10, [run('a', 8)]))), 0)
})

test('where the folder was never told, the project is not known', () => {
  const history = after(session(10, [], { cwd: undefined, failed: 'session.root' }))
  assert.deepEqual(summaryOf(history, { period: 1, project: '' }, NOW).projects, ['Not known'])
})

test('the sequences in which the agents were counted twice', () => {
  const r = usd => [run('r', usd)]
  const untold = usd => session(usd, [], { failed: 'agent.list' })
  const start = [session(1, r(0.5)), untold(5), untold(6)]
  assert.equal(spent(after(...start, session(6, r(4)))), 6)
  assert.equal(spent(after(...start, session(6, r(4)), session(12, r(4)))), 12)
  assert.equal(spent(after(...start, session(12, r(4)))), 12)
  assert.equal(spent(after(untold(5), session(5, r(4)))), 5)
})
