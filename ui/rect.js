// An element's box under #app, which ui/layout.js zooms, in the window's pixels. Chromium tells it so.
// WebKit before standardized CSS zoom, as on macOS and Linux, tells it divided by the zoom.

/** Asked of an element of its own, once for each page: not by the browser's name. */
let probed

function isDivided() {
  if (probed?.page !== document) {
    const probe = document.createElement('div')
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: '10px', height: '10px', zoom: '2' })
    document.body.append(probe)
    probed = { page: document, is: probe.getBoundingClientRect().width < 15 }
    probe.remove()
  }
  return probed.is
}

export function rectOf(element) {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect()
  const app = document.getElementById('app')
  // Not what is beside #app, as the settings' button is in the mini view: the zoom left on #app is not its own.
  const isZoomed = !app.hidden && app.contains(element)
  const by = isZoomed && isDivided() ? Number(app.style.zoom) || 1 : 1
  return { left: left * by, top: top * by, right: right * by, bottom: bottom * by, width: width * by, height: height * by }
}
