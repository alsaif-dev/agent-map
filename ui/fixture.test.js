// The file the mod writes, as its own test makes it, read the way the app reads it.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin from '../mod/.claude-plugin/plugin.json' with { type: 'json' }
import written from '../mod/hooks/shared.fixture.mjs'
import { cleanSession } from './clean.js'

/** Every value in `told` is in `read`, at the same place and unchanged. */
function keeps(read, told, at) {
  if (typeof told !== 'object' || told === null) return assert.equal(read, told, at)
  for (const [key, value] of Object.entries(told)) keeps(read?.[key], value, `${at}.${key}`)
}

test("the mod writes its plugin's version", () => assert.equal(written.version, plugin.version))

test('nothing the mod writes is lost or changed in reading', () => {
  const { roster, usage, calls, ...rest } = written
  const read = cleanSession(JSON.parse(JSON.stringify(written)))
  keeps(read, rest, 'session')
  // A call's id is the mod's own.
  for (const [id, running] of Object.entries(calls)) keeps(read.calls[id], running.map(({ tool, detail }) => ({ tool, detail })), `session.calls.${id}`)
  keeps(read.roster, Object.values(roster), 'session.roster')
  // Of the context the app shows its size alone, and of the plan's limits all.
  keeps(read.usage, { ...usage, context: { tokens: usage.context.tokens } }, 'session.usage')
})
