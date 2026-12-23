// A screen of the settings' own, in place of the rest of them, with a button to go back.

const $ = selector => document.querySelector(selector)

/**
 * `open` shows the `screen`, `enter` says what then takes the focus, and `onScreen` is told each time one
 * screen takes the other's place.
 */
export function initScreen({ open, screen, enter, onScreen }) {
  const panel = $('#settings-panel')
  const main = $('#settings-main')
  const back = screen.querySelector('.back')

  function show(isOn) {
    main.hidden = isOn
    screen.hidden = !isOn
    panel.setAttribute('aria-labelledby', isOn ? screen.querySelector('h2').id : 'settings-title')
    panel.scrollTop = 0
    onScreen()
  }

  open.onclick = () => {
    const first = enter()
    show(true)
    ;(first() ?? back).focus()
  }
  function goBack() {
    show(false)
    open.focus()
  }
  back.onclick = goBack
  // On such a screen Escape goes back; on the rest it closes the panel, as the browser does.
  addEventListener('keydown', event => {
    if (event.key !== 'Escape' || screen.hidden || !panel.matches(':popover-open')) return
    event.preventDefault()
    goBack()
  })
  panel.addEventListener('beforetoggle', event => event.newState === 'open' && !screen.hidden && show(false))
}
