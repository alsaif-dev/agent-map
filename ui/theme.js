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
}
