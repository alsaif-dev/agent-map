// node --test ui/update.test.js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUpdates, viewOf } from './update.js'

/** The updates with a Rust side whose answers are given by hand. */
function setup() {
  const calls = []
  const invoke = (command, args) => new Promise((resolve, reject) => calls.push({ command, args, resolve, reject }))
  class Channel {}
  const updates = createUpdates({ invoke, Channel }, () => {})
  /** Presses the button and answers what it asked. */
  const press = async (answer, how = 'resolve') => {
    const done = updates.press()
    calls.at(-1)[how](answer)
    await done
    return viewOf(updates.state())
  }
  return { updates, calls, press, view: () => viewOf(updates.state()), asked: () => calls.map(one => one.command) }
}

test('nothing is asked until the button is pressed', () => {
  const { asked, view } = setup()
  assert.deepEqual(asked(), [])
  assert.deepEqual([view().button, view().status, view().isBusy], ['Check for updates', '', false])
})

test('up to date, and a newer version that waits to be asked for', async () => {
  const { press, asked } = setup()
  assert.equal((await press(null)).status, 'You have the latest version.')
  const found = await press('1.2.0')
  assert.deepEqual([found.status, found.button], ['Version 1.2.0 is available.', 'Update and restart'])
  assert.deepEqual(asked(), ['update_check', 'update_check'])
})

test('a second press while busy starts nothing, whether checking or downloading', async () => {
  const { updates, calls, view, asked } = setup()
  const check = updates.press()
  updates.press()
  assert.deepEqual([view().button, view().isBusy], ['Checking…', true])
  calls[0].resolve('1.2.0')
  await check
  updates.press()
  updates.press()
  assert.deepEqual(asked(), ['update_check', 'update_install'])
})

test('the download says how far it is, then that it installs', () => {
  const { updates, calls, view } = setup()
  updates.press()
  calls[0].resolve('1.2.0')
  return Promise.resolve().then(() => {
    updates.press()
    const { progress } = calls[1].args
    assert.equal(view().percent, undefined)
    progress.onmessage({ done: 50, total: 200, isInstalling: false })
    assert.deepEqual([view().status, view().percent, view().isLoading], ['Downloading version 1.2.0…', 25, true])
    progress.onmessage({ done: 90, total: null, isInstalling: false })
    assert.equal(view().percent, undefined)
    progress.onmessage({ done: 200, total: 200, isInstalling: true })
    assert.deepEqual([view().button, view().isBusy, view().isLoading], ['Installing…', true, false])
    progress.onmessage({ done: 1, total: 200, isInstalling: false })
    assert.equal(view().button, 'Installing…')
  })
})

test('each failed check says why, and pressing again checks again', async () => {
  for (const [kind, words] of [['offline', /Could not reach GitHub/], ['unreadable', /could not be read/]]) {
    const { press, asked } = setup()
    const view = await press({ kind, detail: 'x' }, 'reject')
    assert.match(view.error, words)
    assert.equal(view.button, 'Try again')
    await press(null)
    assert.deepEqual(asked(), ['update_check', 'update_check'])
  }
})

test('an answer with no update in it is no error', async () => {
  const { press } = setup()
  const view = await press({ kind: 'unpublished', detail: 'x' }, 'reject')
  // Also what a busy or refusing server, or a proxy, gets: the words must be true of those too.
  assert.deepEqual([view.status, view.error, view.button], ['No update was found online. Try again later.', '', 'Check for updates'])
})

test('a copy its package manager updates says so, which is no error', async () => {
  const { press } = setup()
  const view = await press({ kind: 'packaged', detail: 'x' }, 'reject')
  assert.deepEqual([view.status, view.error, view.button], ['Updates come from your package manager.', '', 'Check for updates'])
})

test('a failed install says nothing was installed; trying again looks again first', async () => {
  for (const [kind, words] of [
    ['download', /download failed. Nothing was installed/],
    ['signature', /signature was refused. Nothing was installed/],
    ['noKey', /no signing key.*Nothing was installed/],
    ['install', /could not be installed: disk full/],
  ]) {
    const { press, asked } = setup()
    await press('1.2.0')
    const view = await press({ kind, detail: 'disk full' }, 'reject')
    assert.match(view.error, words)
    assert.equal(view.button, 'Try again')
    // The release may have been replaced meanwhile, and installing what is there now is asked for anew.
    const found = await press('1.2.1')
    assert.deepEqual([asked().at(-1), found.button], ['update_check', 'Update and restart'], kind)
    await press(null)
    assert.equal(asked().at(-1), 'update_install', kind)
  }
})
