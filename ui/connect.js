// The connection to Claude Code, in words and buttons. Drawn in the settings and, where there is
// nothing to show and no connection, under the notice.

import { words as system } from './system.js'

const { invoke } = window.__TAURI__.core

/** What Rust last told, none before the first look. */
let status
/** Why there is none and where this app's copy is, where the last look failed. */
let unchecked
/** A session has been read since the app started. */
let hasHeard = false
/** What is being done, said while it is. */
let busy = ''
/** What the last change came to, and what went wrong. */
let done = ''
let error = ''

const CONNECTED = 'Connected. Restart open Claude sessions to see them here.'
/** The newest Claude Code the mod has been tested with. */
const TESTED = '2.1.355'

function el(tag, text, className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = className
  return node
}

/** The words for a state, and what can be done about it. */
function said() {
  if (busy) return { words: busy, buttons: [] }
  const again = ['Try again', tryAgain]
  if (!status) {
    if (!unchecked) return { words: 'Checking…', buttons: [] }
    const words = 'Agent Map could not check whether it is connected to Claude Code.'
    return { words, reason: `Reason: ${unchecked.reason}`, buttons: [again], own: unchecked.own }
  }
  const { state, folder, ours, own } = status
  const elsewhere = folder && !ours ? `, from another folder: ${folder}` : ''
  const connect = ['Connect', () => change('claude_connect', 'Connecting…', CONNECTED)]
  const useOurs = ["Use this app's copy", () => change('claude_connect', 'Connecting…', CONNECTED)]
  const disconnect = ['Disconnect', () => change('claude_disconnect', 'Disconnecting…', 'Disconnected.')]
  if (state === 'notFound') {
    const words = `Claude Code was not found on this ${system.computer}. If it is not installed yet, install it and try again. If it is, run these two commands in a terminal:`
    return { words, buttons: [again], own }
  }
  // A marketplace can be left where removing it failed, and Disconnect is how to try that again.
  if (state === 'notConnected') return { words: done || 'Not connected.', buttons: status.isListed ? [connect, disconnect] : [connect] }
  if (state === 'turnedOff') return { words: `Turned off${elsewhere || '.'}`, buttons: [connect, disconnect] }
  return { words: done || `Connected${elsewhere || '.'}`, buttons: elsewhere ? [useOurs, disconnect] : [disconnect], note: system.removal }
}

/** Built anew only when it changes, so that focus and a selection survive. */
function drawInto(root, parts) {
  const key = JSON.stringify([parts.words, parts.reason, parts.buttons.map(([name]) => name), parts.own, parts.note, error])
  if (root.dataset.key === key) return
  root.dataset.key = key
  const hadFocus = root.contains(document.activeElement)
  const words = el('p', parts.words)
  words.hidden = !parts.words
  words.setAttribute('role', 'status')
  // Takes the focus while a button is away.
  words.tabIndex = -1
  const nodes = [words]
  const byHand = parts.own
    ? [el('pre', `claude plugin marketplace add "${parts.own}"\nclaude plugin install session-panel@agent-map --scope user`)]
    : []
  if (parts.reason) nodes.push(el('p', parts.reason, 'error'))
  else nodes.push(...byHand)
  for (const [name, act] of parts.buttons) {
    const button = el('button', name, 'plain')
    button.type = 'button'
    button.onclick = act
    nodes.push(button)
  }
  if (parts.note) nodes.push(el('p', parts.note))
  if (parts.reason && byHand.length) nodes.push(el('p', 'Or connect by hand, with these two commands in a terminal:'), ...byHand)
  if (error) {
    const alert = el('p', error, 'error')
    alert.setAttribute('role', 'alert')
    nodes.push(alert)
  }
  root.replaceChildren(...nodes)
  if (hadFocus) (root.querySelector('button') ?? words).focus()
}

/** `isAlone`: no session is open, so the notice may offer to connect. */
let isAlone = false

export function drawConnect(alone = isAlone) {
  // Asked again each time the last session closes: much may have changed while any was open.
  const isNewlyAlone = alone && !isAlone
  isAlone = alone
  if (isNewlyAlone) look()
  const parts = said()
  drawInto(document.querySelector('#claude-code'), parts)
  const offer = document.querySelector('#offer')
  // Only where there is something to offer, or something just done to tell of.
  offer.hidden = !isAlone || !(status ? status.state !== 'connected' || done || error : unchecked)
  if (offer.hidden) return
  // What the notice above has said is not said again, and disconnecting is left to the settings.
  const isSaid = unchecked ? !busy : parts.words === 'Not connected.' || (parts.words === CONNECTED && !hasWritten())
  drawInto(offer, {
    ...parts,
    words: isSaid ? '' : parts.words,
    note: '',
    buttons: parts.buttons.filter(([name]) => name !== 'Disconnect'),
  })
}

const hasWritten = () => hasHeard || status?.written !== false

export const heardSession = () => {
  hasHeard = true
}

/** What a map with nothing on it says. */
export function emptyNotice() {
  if (!status && unchecked) return 'Agent Map could not check its connection to Claude Code.'
  if (status && status.state !== 'connected') return 'Agent Map is not connected to Claude Code.'
  if (!hasWritten()) {
    return `No session has reported yet. Restart any Claude Code sessions that are already open. Agent Map was tested with Claude Code ${TESTED}.`
  }
  return 'No Claude session is open. Start one and its map appears here.'
}

async function tryAgain() {
  busy = 'Checking…'
  drawConnect()
  await ask()
  busy = ''
  drawConnect()
}

async function ask() {
  try {
    status = await invoke('claude_status')
    unchecked = undefined
    error = ''
  } catch (cause) {
    // What was told before may no longer be so.
    unchecked = { reason: cause?.reason ?? String(cause), own: cause?.own || status?.own || unchecked?.own }
    status = undefined
  }
}

export async function look() {
  // A change asks for itself, when it is through.
  if (busy) return
  // What was done before may have been changed since, outside the app.
  done = ''
  await ask()
  drawConnect()
}

async function change(command, doing, after) {
  busy = doing
  done = error = ''
  drawConnect()
  let failed = ''
  try {
    await invoke(command)
    done = after
  } catch (cause) {
    failed = String(cause)
  }
  // Still said to be at it, so that the state from before is not shown beside what was done.
  await ask()
  busy = ''
  if (failed) error = failed
  drawConnect()
}
