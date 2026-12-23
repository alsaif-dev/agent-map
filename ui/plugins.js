// Which plugins' agents the map shows: a screen of the settings' own.

import { isShown, offeredPlugins, setShown } from './model.js'
import { initScreen } from './screens.js'

const $ = selector => document.querySelector(selector)

const isTicked = plugin => isShown(`${plugin}:`)

/** The button that opens it, left out where no plugin has offered an agent. */
export function drawPlugins() {
  const plugins = offeredPlugins()
  const open = $('#plugins-open')
  open.hidden = plugins.length === 0
  const text = `${plugins.filter(isTicked).length} of ${plugins.length} shown`
  const current = open.querySelector('.current')
  if (current.textContent !== text) current.textContent = text
}

function choice(plugin) {
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = isTicked(plugin)
  input.onchange = () => {
    setShown(plugin, input.checked)
    drawPlugins()
  }
  const label = document.createElement('label')
  label.append(input, plugin)
  return label
}

export function initPlugins(onScreen) {
  const screen = $('#settings-plugins')
  const list = screen.querySelector('.options')
  initScreen({
    open: $('#plugins-open'),
    screen,
    onScreen,
    enter() {
      list.replaceChildren(...offeredPlugins().map(choice))
      return () => list.querySelector('input')
    },
  })
  drawPlugins()
}
