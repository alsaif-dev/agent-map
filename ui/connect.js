// The connection to Claude Code, in words and buttons. Drawn in the settings and, where there is
// nothing to show and no connection, under the notice.

const { invoke } = window.__TAURI__.core

/** What Rust last told, none before the first look. */
let status
/** What is being done, said while it is. */
let busy = ''
/** What the last change came to, and what went wrong. */
let done = ''
let error = ''

const CONNECTED = 'Connected. Restart open Claude sessions to see them here.'

function el(tag, text, className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = className
  return node
}

/** The words for a state, and what can be done about it. */
function said() {
  if (busy) return { words: busy, buttons: [] }
  if (!status) return { words: error ? '' : 'Checking…', buttons: [] }
  const { state, folder, ours } = status
  const elsewhere = folder && !ours ? `, from another folder: ${folder}` : ''
  const connect = ['Connect', () => change('claude_connect', 'Connecting…', CONNECTED)]
  const useOurs = ["Use this app's copy", () => change('claude_connect', 'Connecting…', CONNECTED)]
  const disconnect = ['Disconnect', () => change('claude_disconnect', 'Disconnecting…', 'Disconnected.')]
  if (state === 'notFound') return { words: 'Claude Code was not found. To connect, run these two commands:', buttons: [], isByHand: true }
  // A marketplace can be left where removing it failed, and Disconnect is how to try that again.
  if (state === 'notConnected') return { words: done || 'Not connected.', buttons: status.isListed ? [connect, disconnect] : [connect] }
  if (state === 'turnedOff') return { words: `Turned off${elsewhere || '.'}`, buttons: [connect, disconnect] }
  return { words: done || `Connected${elsewhere || '.'}`, buttons: elsewhere ? [useOurs, disconnect] : [disconnect] }
}

/** Built anew only when it changes, so that focus and a selection survive. */
function drawInto(root, parts) {
  const key = JSON.stringify([parts.words, parts.buttons.map(([name]) => name), parts.isByHand, status?.own, error])
  if (root.dataset.key === key) return
  root.dataset.key = key
  const hadFocus = root.contains(document.activeElement)
  const words = el('p', parts.words)
  words.hidden = !parts.words
  words.setAttribute('role', 'status')
  // Takes the focus while a button is away.
  words.tabIndex = -1
  const nodes = [words]
  if (parts.isByHand) {
    nodes.push(el('pre', `claude plugin marketplace add "${status.own}"\nclaude plugin install session-panel@agent-map --scope user`))
  }
  for (const [name, act] of parts.buttons) {
    const button = el('button', name, 'plain')
    button.type = 'button'
    button.onclick = act
    nodes.push(button)
  }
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
  offer.hidden = !isAlone || !(status && (status.state !== 'connected' || done || error))
  if (offer.hidden) return
  // The notice above has said that it is not connected, and disconnecting is left to the settings.
  drawInto(offer, {
    ...parts,
    words: parts.words === 'Not connected.' ? '' : parts.words,
    buttons: parts.buttons.filter(([name]) => name !== 'Disconnect'),
  })
}

/** Whether to say the app is not connected, for the notice of an empty map. */
export const isUnconnected = () => Boolean(status) && status.state !== 'connected'

async function ask() {
  try {
    status = await invoke('claude_status')
    error = ''
  } catch (cause) {
    error = `Could not ask Claude Code: ${cause}`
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
