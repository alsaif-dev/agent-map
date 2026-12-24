// Pictures of the app's own screens, asked of a WebView2 started with --remote-debugging-port: the map, the
// settings and the mini view, as a press of their buttons leaves them. It adds nothing to the app.
import { writeFileSync } from 'node:fs'

const wait = ms => new Promise(done => setTimeout(done, ms))
const within = (ms, what, promise) =>
  Promise.race([promise, wait(ms).then(() => Promise.reject(new Error(`${what} took too long`)))])

export async function pages(port, path) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(10_000) })).json()
  const target = list.find(one => one.type === 'page')
  if (!target) throw new Error('no page to look at')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await within(10_000, 'connecting', new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail))))
  const waiting = new Map()
  let last = 0
  socket.onmessage = message => {
    const { id, result, error } = JSON.parse(message.data)
    waiting.get(id)?.(result ?? error)
  }
  const call = (method, params = {}) =>
    within(20_000, method, new Promise(done => {
      waiting.set(++last, done)
      socket.send(JSON.stringify({ id: last, method, params }))
    }))
  const press = id => call('Runtime.evaluate', { expression: `document.getElementById('${id}').click()`, userGesture: true })
  const shot = async name => {
    await wait(3_000)
    const { data } = await call('Page.captureScreenshot')
    writeFileSync(`${path}-${name}.png`, Buffer.from(data, 'base64'))
  }
  await shot('map')
  await press('settings')
  await shot('settings')
  await press('settings-back')
  await press('mini')
  await shot('mini')
  socket.close()
}
