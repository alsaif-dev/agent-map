// node --test ui/lists.test.js
// The lists left out in the settings are only not drawn.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const saved = new Map()
globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, String(value)) }
const { claudeOf, groupsOf, isListShown, isOfList, isOfPlugin, LISTS, miniOf, needsOf, sessionFrom, setListShown } = await import('./model.js')

const run = (id, over = {}) => ({ id, kind: id, title: id, status: 'running', parentId: '', startTime: 0, endedAt: 0, ...over })
const roster = [
  { name: 'builder', source: 'userSettings' },
  { name: 'Explore', source: 'built-in' },
  { name: 'kit:helper', source: 'plugin' },
]
const session = (runs = [], over = {}) =>
  sessionFrom({ isBusy: true, state: { status: 'busy' }, calls: {}, isPartial: false, roster, ...over, agents: Object.fromEntries(runs.map(one => [one.id, one])) })
const linesOf = it => groupsOf(it, 0).map(group => group.line)
const agentIn = (it, id) => groupsOf(it, 0).flatMap(group => group.agents).find(one => one.id === id)

/** Runs `check` with these lists left out. */
function without(lines, check) {
  for (const line of lines) setListShown(line, false)
  try {
    check()
  } finally {
    for (const line of lines) setListShown(line, true)
  }
}

test('all lists are shown by default, and each can be left out', () => {
  const it = session()
  const all = ['yours', 'built-in', 'other']
  assert.deepEqual(LISTS.map(list => list.line), all)
  assert.deepEqual(linesOf(it), all)
  for (const line of all) {
    without([line], () => {
      assert.deepEqual(linesOf(it), all.filter(one => one !== line))
      assert.deepEqual(JSON.parse(saved.get('hiddenLists')), [line])
    })
  }
  without(all, () => assert.deepEqual(linesOf(it), []))
  assert.deepEqual(linesOf(it), all)
})

test('a damaged or unknown saved choice hides nothing it does not name', async () => {
  const cases = [['{', []], ['"yours"', []], ['{"yours":true}', []], ['null', []], ['[1,"nothing",null]', []], ['["built-in","gone"]', ['built-in']]]
  for (const [i, [text, hidden]] of cases.entries()) {
    saved.set('hiddenLists', text)
    const model = await import(`./model.js?saved${i}`)
    assert.deepEqual(model.LISTS.map(list => list.line).filter(line => !model.isListShown(line)), hidden, text)
  }
  saved.delete('hiddenLists')
  assert.ok(isListShown('yours'))
})

test('work from an agent of a list left out comes from Claude, by one route', () => {
  const runs = [
    run('Explore'),
    run('one', { kind: 'builder', parentId: 'Explore' }),
    run('two', { kind: 'builder' }),
  ]
  const it = session(runs)
  assert.deepEqual(agentIn(it, 'builder').from.map(one => one.kind).sort(), ['Explore', undefined])
  without(['built-in'], () => assert.deepEqual(agentIn(it, 'builder').from, [{ kind: undefined, isMoving: true }]))
})

test('hiding changes neither what Claude is doing nor what needs you', () => {
  const runs = [run('Explore')]
  const it = session(runs, { isBusy: false, asking: { Explore: { tool: 'Bash', detail: 'ls' } } })
  const before = [claudeOf(it), needsOf([it], 0), it.agents.length]
  without(['built-in'], () => {
    assert.deepEqual([claudeOf(it), needsOf([it], 0), it.agents.length], before)
    assert.equal(needsOf([it], 0)[0].name, 'Explore')
    assert.equal(claudeOf(it).state, 'Waiting for Explore')
  })
})

test('the mini view still lists a session where only agents left out are at work', () => {
  // Its parent is done, so Claude itself is ready.
  const runs = [run('one', { kind: 'builder', status: 'completed' }), run('Explore', { parentId: 'one' })]
  const it = session(runs, { isBusy: false, state: { status: 'idle' } })
  assert.equal(claudeOf(it).state, 'Ready')
  without(['built-in'], () => {
    const [one] = miniOf([it], 0)
    assert.deepEqual([one.state, one.agents], ['Ready', []])
  })
  without(['yours', 'built-in', 'other'], () => assert.equal(miniOf([it], 0).length, 1))
})

test('unticking tells which agent it takes off the map', () => {
  const it = session()
  assert.equal(isOfList('built-in', 'Explore', it, 0), true)
  assert.equal(isOfList('built-in', 'builder', it, 0), false)
  assert.equal(isOfList('other', 'gone', it, 0), false)
  assert.equal(isOfPlugin('kit', 'kit:helper'), true)
  assert.equal(isOfPlugin('kit', 'builder'), false)
})
