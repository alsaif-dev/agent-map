// Updates, looked for only when asked: what there is to say and what the button does. Rust does the work.

const BUSY = new Set(['checking', 'downloading', 'installing'])

const FAILURES = {
  offline: 'Could not reach GitHub. Check your internet connection.',
  unreadable: 'The update information could not be read.',
  moveFirst: 'Move Agent Map to your Applications folder first, then open it again. Nothing was installed.',
  noBuild: 'There is a newer version, but none for this computer. Nothing was installed.',
  download: 'The download failed. Nothing was installed.',
  signature: "The update's signature was refused. Nothing was installed.",
  noKey: 'This copy of Agent Map has no signing key, so it cannot install updates. Nothing was installed.',
}

/** What the settings show for a state. */
export function viewOf({ step, version, percent, kind, detail }) {
  const view = { status: '', error: '', button: 'Check for updates', isBusy: BUSY.has(step), percent, isLoading: step === 'downloading' }
  if (step === 'checking') return { ...view, status: 'Checking for updates…', button: 'Checking…' }
  if (step === 'current') return { ...view, status: 'You have the latest version.' }
  if (step === 'available') return { ...view, status: `Version ${version} is available.`, button: 'Update and restart' }
  if (step === 'downloading') return { ...view, status: `Downloading version ${version}…`, button: 'Downloading…' }
  if (step === 'installing') return { ...view, status: 'Installing. Agent Map closes and opens again.', button: 'Installing…' }
  if (step !== 'failed') return view
  // No error: before the first release this is how it is.
  if (kind === 'unpublished') return { ...view, status: 'No update was found online. Try again later.' }
  if (kind === 'packaged') return { ...view, status: 'Updates come from your package manager.' }
  return { ...view, error: FAILURES[kind] ?? `The update could not be installed: ${detail}`, button: 'Try again' }
}

export function createUpdates({ invoke, Channel }, onChange) {
  let state = { step: 'idle' }

  function set(next) {
    state = next
    onChange(state)
  }

  const failed = cause => set({ step: 'failed', kind: cause?.kind, detail: cause?.detail ?? String(cause) })

  async function check() {
    set({ step: 'checking' })
    try {
      const version = await invoke('update_check')
      set(version ? { step: 'available', version } : { step: 'current' })
    } catch (cause) {
      failed(cause)
    }
  }

  async function install() {
    const { version } = state
    set({ step: 'downloading', version })
    const progress = new Channel()
    progress.onmessage = ({ done, total, isInstalling }) => {
      // One may arrive after the end has been told.
      if (state.step !== 'downloading') return
      if (isInstalling) set({ step: 'installing', version })
      else set({ step: 'downloading', version, percent: total ? Math.min(100, Math.floor((done / total) * 100)) : undefined })
    }
    try {
      await invoke('update_install', { progress })
    } catch (cause) {
      failed(cause)
    }
  }

  return {
    state: () => state,
    /**
     * The one button: it installs what a check has just found, and else checks. So a failed install is tried
     * again from a new check, as the release may have been replaced, and installing takes its own press.
     */
    press() {
      if (BUSY.has(state.step)) return
      return state.step === 'available' ? install() : check()
    },
  }
}

/** Puts it in the settings, where it stays as it is while they are closed. */
export function initUpdates(tauri) {
  const $ = selector => document.querySelector(selector)
  const button = $('#update-button')
  const bar = $('#update-progress progress')

  function draw(state) {
    const view = viewOf(state)
    $('#update-status').textContent = view.status
    $('#update-error').textContent = view.error
    button.textContent = view.button
    // Not `disabled`, which would take the focus from it.
    button.setAttribute('aria-disabled', view.isBusy)
    $('#update-progress').hidden = !view.isLoading
    if (view.percent === undefined) bar.removeAttribute('value')
    else bar.value = view.percent
    $('#update-progress span').textContent = view.percent === undefined ? '' : `${view.percent}%`
  }

  const updates = createUpdates(tauri, draw)
  button.onclick = () => updates.press()
  draw(updates.state())
  tauri.invoke('update_version').then(version => ($('#version').textContent = `Version ${version}`), console.error)
}
