// The themes: a screen of the settings' own.

import { initScreen } from './screens.js'

const $ = selector => document.querySelector(selector)

/** `onScreen` is told each time one screen takes the other's place. */
export function initPalettes(onScreen) {
  const themes = $('#settings-themes')
  const open = $('#themes-open')
  const names = { default: 'Default', ...window.themes }
  const current = () => document.documentElement.dataset.theme ?? 'default'

  function showCurrent() {
    open.querySelector('.swatch').dataset.theme = current()
    open.querySelector('.name').textContent = names[current()]
  }

  function choice([id, name]) {
    const input = document.createElement('input')
    input.type = 'radio'
    input.name = 'palette'
    input.checked = id === current()
    input.onchange = () => {
      if (id === 'default') delete document.documentElement.dataset.theme
      else document.documentElement.dataset.theme = id
      localStorage.setItem('palette', id)
      showCurrent()
    }
    const swatch = open.querySelector('.swatch').cloneNode(true)
    swatch.dataset.theme = id
    const label = document.createElement('label')
    label.append(input, swatch, name)
    return label
  }

  themes.querySelector('.themes').append(...Object.entries(names).map(choice))
  showCurrent()
  initScreen({ open, screen: themes, onScreen, enter: () => () => themes.querySelector('input:checked') })
}
