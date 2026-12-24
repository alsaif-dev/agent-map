// The settings: a page of their own in place of the map, in tabs.

const $ = selector => document.querySelector(selector)

/** The tab that a key on the tab at `from` leads to; null for a key that is not the tabs'. */
export function tabAfter(key, from, count) {
  if (key === 'ArrowRight') return (from + 1) % count
  if (key === 'ArrowLeft') return (from + count - 1) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** What Escape does: one thing at a time, the innermost first. The history dialog closes by itself. */
export function escapeOf({ isSettings, isAsking, isHistory, hasDetail }) {
  if (isHistory) return null
  if (isSettings) return isAsking ? 'cancel-delete' : 'map'
  return hasDetail ? 'close-detail' : null
}

/** `onResize` is told each time the page's height may have changed with the tab. */
export function initSettings(onResize) {
  const page = $('#settings-page')
  const tabs = [...page.querySelectorAll('[role="tab"]')]
  /** The tab last used, while the app runs. */
  let chosen = 0

  function choose(index) {
    chosen = index
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', i === index)
      tab.tabIndex = i === index ? 0 : -1
      $(`#${tab.getAttribute('aria-controls')}`).hidden = i !== index
    })
    $('#settings-body').scrollTop = 0
    onResize()
  }

  tabs.forEach((tab, i) => {
    tab.onclick = () => choose(i)
    tab.onkeydown = event => {
      const next = tabAfter(event.key, i, tabs.length)
      if (next === null) return
      event.preventDefault()
      choose(next)
      tabs[next].focus()
    }
  })

  return {
    isOpen: () => !page.hidden,
    open() {
      page.hidden = false
      choose(chosen)
      tabs[chosen].focus()
    },
    close() {
      page.hidden = true
    },
    /** As tall as all of the tab, with nothing to scroll. */
    height: () => $('#settings-head').offsetHeight + $('#settings-content').offsetHeight,
  }
}
