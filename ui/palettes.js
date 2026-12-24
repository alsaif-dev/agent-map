// The themes, as cards on the settings' Look tab.

const $ = selector => document.querySelector(selector)

export function initPalettes() {
  const names = { default: 'Default', ...window.themes }
  const current = () => document.documentElement.dataset.theme ?? 'default'

  function choice([id, name]) {
    const input = document.createElement('input')
    input.type = 'radio'
    input.name = 'palette'
    input.checked = id === current()
    input.onchange = () => {
      if (id === 'default') delete document.documentElement.dataset.theme
      else document.documentElement.dataset.theme = id
      localStorage.setItem('palette', id)
    }
    const swatch = document.createElement('span')
    swatch.className = 'swatch'
    swatch.dataset.theme = id
    swatch.setAttribute('aria-hidden', 'true')
    swatch.append(...[1, 2, 3].map(() => document.createElement('i')))
    const label = document.createElement('label')
    label.append(input, swatch, name)
    return label
  }

  $('.themes').append(...Object.entries(names).map(choice))
}
