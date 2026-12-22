// The themes: a screen of the settings' own, in place of the rest of them.

const $ = selector => document.querySelector(selector)

/** `onScreen` is told each time one screen takes the other's place. */
export function initPalettes(onScreen) {
  const panel = $('#settings-panel')
  const main = $('#settings-main')
  const themes = $('#settings-themes')
  const open = $('#themes-open')
  const back = $('#themes-back')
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

  function show(isThemes) {
    main.hidden = isThemes
    themes.hidden = !isThemes
    panel.setAttribute('aria-labelledby', isThemes ? 'themes-title' : 'settings-title')
    panel.scrollTop = 0
    onScreen()
  }

  themes.querySelector('.themes').append(...Object.entries(names).map(choice))
  showCurrent()
  open.onclick = () => {
    show(true)
    ;(themes.querySelector('input:checked') ?? back).focus()
  }
  function goBack() {
    show(false)
    open.focus()
  }
  back.onclick = goBack
  // On the themes, Escape goes back; on the rest it closes the panel, as the browser does.
  addEventListener('keydown', event => {
    if (event.key !== 'Escape' || themes.hidden || !panel.matches(':popover-open')) return
    event.preventDefault()
    goBack()
  })
  panel.addEventListener('beforetoggle', event => event.newState === 'open' && show(false))
}
