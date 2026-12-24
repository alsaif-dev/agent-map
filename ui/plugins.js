// The settings' Agents tab: which of the map's lists and which plugins' agents are shown.

import { isListShown, isOfList, isOfPlugin, isShown, LISTS, offeredPlugins, setListShown, setShown } from './model.js'

const $ = selector => document.querySelector(selector)

const ABOUT = { other: 'Plugin agents are in this list' }

/** A row with its name on the left and its checkbox on the right, all of it clickable. */
function choice(id, title, isOn, set, about) {
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = isOn
  input.onchange = () => set(input.checked)
  const words = document.createElement('span')
  words.append(title)
  if (about) {
    const more = document.createElement('small')
    more.id = `about-${id}`
    more.textContent = about
    words.append(more)
    input.setAttribute('aria-label', title)
    input.setAttribute('aria-describedby', more.id)
  }
  const label = document.createElement('label')
  label.className = 'set-row'
  label.append(words, input)
  return label
}

/**
 * Built each time the settings open. `onList` draws the map anew; `onUntick` is told, before something is
 * left out, which agents that takes off the map.
 */
export function drawAgents({ onList, onUntick }) {
  $('#list-choices').replaceChildren(
    ...LISTS.map(({ line, title }) =>
      choice(
        line,
        title,
        isListShown(line),
        on => {
          if (!on) onUntick((id, session, now) => isOfList(line, id, session, now))
          setListShown(line, on)
          onList()
        },
        ABOUT[line],
      ),
    ),
  )
  const plugins = offeredPlugins()
  $('#plugin-section').hidden = plugins.length === 0
  $('#plugin-choices').replaceChildren(
    ...plugins.map(plugin =>
      choice(plugin, plugin, isShown(`${plugin}:`), on => {
        if (!on) onUntick(id => isOfPlugin(plugin, id))
        setShown(plugin, on)
      }),
    ),
  )
}
