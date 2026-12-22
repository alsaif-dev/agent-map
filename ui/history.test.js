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

test('a total that went down was started again, so all of it is new', () => {
  assert.deepEqual(today(after(session(10, [run('builder', 6, 500)]), session(2, [run('x', 1, 50)]))), { builder: [6, 500], x: [1, 50], Claude: [5, 0] })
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

test('hidden agents are one row, an unseen remainder is not known, and no usage is skipped', () => {
  const hidden = run('h', 2, 10, 'feature-dev:code-architect')
  assert.deepEqual(today(after(session(5, [hidden], { isPartial: true }))), { 'Not known': [3, 0], 'Other agents': [2, 10] })
  assert.equal(additions({}, 0, [session(undefined, [hidden]), session(5, [], { isPartial: null })], NOW).added.length, 0)
})

test('usage goes to the day it was seen and to its project, and old days go', () => {
  let history = record(emptyHistory(NOW), [session(10)], NOW)
  history = record(history, [session(14), session(1, [run('a', 1)], { sessionId: 'n', cwd: 'C:\\x\\scratch-workspaces\\y\\scratch-2026', title: 'A chat' })], NOW + DAY)
  const all = summaryOf(history, { period: 7, project: '' }, NOW + DAY)
  assert.deepEqual(all.projects, ['A chat', 'shop'])
  assert.deepEqual(all.bars.slice(-2).map(bar => [bar.day, bar.claude, bar.agents]), [[dayOf(NOW), 10, 0], [dayOf(NOW + DAY), 4, 1]])
  assert.equal(all.bars.length, 7)
  assert.equal(summaryOf(history, { period: 30, project: 'shop' }, NOW + DAY).total, 14)
  assert.equal(summaryOf(history, { period: 1, project: 'A chat' }, NOW + DAY).agentShare, 100)
  const later = record(history, [], NOW + 366 * DAY)
  assert.deepEqual(Object.keys(later.days), [dayOf(NOW + DAY)])
  assert.deepEqual(later.seen, {})
})
