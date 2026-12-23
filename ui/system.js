// What the page says differently on each system.

export const systemOf = agent => (/Macintosh|Mac OS X/.test(agent) ? 'mac' : /Linux|X11/.test(agent) ? 'linux' : 'windows')

const system = systemOf(globalThis.navigator?.userAgent ?? '')

export const wordsFor = system =>
  ({
    windows: { autostart: 'Start with Windows', computer: 'PC' },
    mac: { autostart: 'Open at login', computer: 'Mac' },
    linux: { autostart: 'Start when you sign in', computer: 'computer' },
  })[system]

export const words = wordsFor(system)
