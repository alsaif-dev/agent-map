// What the page says differently on each system.

export const systemOf = agent => (/Macintosh|Mac OS X/.test(agent) ? 'mac' : /Linux|X11/.test(agent) ? 'linux' : 'windows')

const system = systemOf(globalThis.navigator?.userAgent ?? '')

const REMOVAL = 'Before you remove Agent Map, press Disconnect: Claude Code keeps its plugin until you do.'

export const wordsFor = system =>
  ({
    // Windows' uninstaller disconnects by itself; nothing does elsewhere.
    windows: { autostart: 'Start with Windows', computer: 'PC', removal: '' },
    mac: { autostart: 'Open at login', computer: 'Mac', removal: REMOVAL },
    linux: { autostart: 'Start when you sign in', computer: 'computer', removal: REMOVAL },
  })[system]

export const words = wordsFor(system)
