// A classic script in the head, so that what was picked is on before anything is drawn.
{
  const root = document.documentElement
  /** The themes of ui/themes.css by name, for ui/main.js to list. */
  window.themes = {
    catppuccin: 'Catppuccin',
    dracula: 'Dracula',
    github: 'GitHub',
    gruvbox: 'Gruvbox',
    nord: 'Nord',
    one: 'One',
    'rose-pine': 'Rosé Pine',
    solarized: 'Solarized',
    'tokyo-night': 'Tokyo Night',
  }
  const palette = localStorage.getItem('palette')
  if (Object.hasOwn(window.themes, palette)) root.dataset.theme = palette
  // Light or dark; with neither picked, style.css follows Windows.
  const theme = localStorage.getItem('theme')
  if (theme === 'light' || theme === 'dark') root.style.colorScheme = theme

  // Safari before 17.5, on a Mac not brought up to date, has no light-dark(), which every colour here is
  // written with: the one that goes is put in by hand, and again where light or dark changes.
  addEventListener('DOMContentLoaded', () => {
    if (CSS.supports('color', 'light-dark(red, blue)')) return
    const pairs = [...document.styleSheets]
      .flatMap(sheet => [...sheet.cssRules])
      .flatMap(({ style }) => [...(style ?? [])].map(name => ({ style, name, both: style.getPropertyValue(name) })))
      .filter(pair => pair.both.includes('light-dark('))
    const system = matchMedia('(prefers-color-scheme: dark)')
    const put = () => {
      const isDark = root.style.colorScheme ? root.style.colorScheme === 'dark' : system.matches
      for (const { style, name, both } of pairs) {
        style.setProperty(name, both.replace(/light-dark\(([^,()]+),\s*([^,()]+)\)/g, (all, light, dark) => (isDark ? dark : light)))
      }
    }
    system.addEventListener('change', put)
    new MutationObserver(put).observe(root, { attributeFilter: ['style'] })
    put()
  })
}
