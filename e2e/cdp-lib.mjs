// What every suite uses to drive the instance over the DevTools protocol, once e2e/run.mjs has
// started it: `connect(port)` gives the page, with `evaluate`, `until` (asks until true), `send` (a
// call of the protocol as it is), `type` and `enter` (real keystrokes), `shot` (a PNG of the window),
// `closeTab` (the tab closed from its header, as a user does), and `prepare` (a terminal tab opened
// and waited for, if none is).
//
// What the app throws and nothing catches, and what Angular's handler of errors says, is kept while
// the suite runs and said as the suite ends, one `PAGE-ERROR` line each: a defect of the app, whatever
// the suite looks at. e2e/regress.mjs counts them as failed checks.
import { writeFileSync } from 'node:fs'

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Closes the tab whose header is named `title` the way a user does, with a real click on the close
 * button of its header. A tab the app is asked to close through its `closeTab` has to be among the
 * app's own tabs, which a tab inside a split is not: so asked, nothing is closed.
 */
export async function closeTab (page, title) {
  const header = `[...document.querySelectorAll('tab-header')].find(h => (h.querySelector('.name')?.textContent || '').trim() === ${JSON.stringify(title)})`
  const button = `(${header})?.querySelector('.buttons button:last-of-type')`
  const at = await page.evaluate(`(() => { const b = ${button}; if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  if (!at) {
    throw new Error(`no tab header named ${JSON.stringify(title)} has a close button`)
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await sleep(150)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 })
  await sleep(500)
  if (!await page.until(`!(${header})`, 40, 150)) {
    throw new Error(`the tab named ${JSON.stringify(title)} was not closed`)
  }
}

const pageErrors = []
/** Thrown in the page and not known yet to be the suite's own doing: given a moment to turn out so */
const held = new Map()
const note = error => {
  if (!pageErrors.includes(error)) pageErrors.push(error)
}
process.on('exit', () => {
  for (const text of held.keys()) note(`thrown: ${text}`)
  for (const error of pageErrors) console.log(`PAGE-ERROR  ${error}`)
})
/** One line of what an error says, with where it was thrown */
const said = text => String(text).split('\n').slice(0, 3).map(line => line.trim()).join(' | ').slice(0, 500)

export const TAB = `(() => {
  const el = [...document.querySelectorAll('session-tools-compose-bar')].find(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.left < window.innerWidth;
  }) || document.querySelector('session-tools-compose-bar');
  return el ? ng.getComponent(el).tab : null;
})()`

export async function connect (port = 9223) {
  const targets = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json())
  const target = targets.find(t => t.type === 'page' && String(t.url).includes('index.html'))
  if (!target) {
    throw new Error('no Tabby page to test')
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let nextId = 1
  const pending = new Map()
  // what the suite's own asking threw, and what was thrown that may yet be its doing
  const own = []
  ws.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data))
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) {
        reject(new Error(JSON.stringify(msg.error)))
      } else {
        resolve(msg.result)
      }
      return
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails
      const text = said(details.exception?.description ?? details.text)
      const at = own.findIndex(item => item.text === text)
      if (at >= 0) {
        own.splice(at, 1)
        return
      }
      // told a moment before the suite is told that its asking threw
      held.set(text, setTimeout(() => { held.delete(text); note(`thrown: ${text}`) }, 1500))
      return
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const args = msg.params.args
      // Angular's handler of what nothing else caught says "ERROR" first; a bootstrap that failed says so
      const first = String(args[0]?.value ?? '')
      if (first === 'ERROR' || first === 'Bootstrap failed' || first.startsWith('Angular bootstrapping error')) {
        note(`said: ${said(args.map(arg => String(arg.description ?? arg.value)).join(' '))}`)
      }
    }
  })
  const send = (method, params = {}, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} timed out`))
    }, timeoutMs)
    pending.set(id, {
      resolve: val => { clearTimeout(timer); resolve(val) },
      reject: err => { clearTimeout(timer); reject(err) },
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
  // what the page throws from now on is told, and what it said to the console before is said again;
  // a page still loading may not answer yet, which is no matter here
  await send('Runtime.enable').catch(() => null)
  const evaluate = async (expression, timeoutMs = 15000) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text
      const text = said(msg)
      // not an error of the app: what this asking threw. Told of it already, or just about to be
      clearTimeout(held.get(text))
      held.delete(text)
      own.push({ text })
      throw new Error(String(msg).split('\n').slice(0, 3).join('\n'))
    }
    return res.result?.value
  }
  const until = async (expression, attempts = 30, intervalMs = 200) => {
    for (let i = 0; i < attempts; i++) {
      if (await evaluate(expression)) return true
      await sleep(intervalMs)
    }
    return false
  }
  const shot = async filePath => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(filePath, Buffer.from(data, 'base64'))
  }
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'char', text: ch })
      await sleep(15)
    }
  }
  const enter = async () => {
    // The key going down and its character in one turn, as a key pressed for real is. Sent apart,
    // a list the key closes gives the focus back to what had it before in between, and the
    // character lands there: on the button that opened the list, it opened the list again.
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const focusTerminal = async () => {
    await evaluate(`(() => { (${TAB})?.frontend?.focus(); return true; })()`)
    await sleep(150)
  }
  const refocus = async () => {
    await send('Page.bringToFront').catch(() => null)
    await focusTerminal()
  }
  const close = () => {
    try { ws.close() } catch { /* ignore */ }
  }
  return { send, evaluate, until, shot, type, enter, focusTerminal, refocus, close }
}

export async function prepare (page) {
  await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready); })()`, 60, 300)
  await sleep(1000)
  // On a fresh profile, open a default local terminal tab if none is open yet
  const opened = await page.evaluate(`(async () => {
    const root = ng.getComponent(document.querySelector('app-root'));
    if (!document.querySelector('session-tools-compose-bar')) {
      const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
      if (btn?.run) await btn.run();
    }
    return JSON.stringify({
      tabs: root.app.tabs.length,
      left: (root.leftToolbarButtons || []).map(b => b.label),
      compose: !!document.querySelector('session-tools-compose-bar'),
    });
  })()`)
  const ok1 = await page.until(`!!document.querySelector('session-tools-compose-bar')`, 50, 300)
  if (!ok1) {
    const state = await page.evaluate(`(() => {
      const root = ng.getComponent(document.querySelector('app-root'));
      return JSON.stringify({ opened: ${JSON.stringify(opened)}, tabs: root.app.tabs.length, active: root.app.activeTab?.constructor?.name, html: document.body.innerText.slice(0, 300) });
    })()`)
    throw new Error('compose bar never appeared: ' + state)
  }
  // Wait until at least one terminal tab has a live xterm and open session
  const ok2 = await page.until(`(() => { const t = ${TAB}; return !!(t && t.frontend && t.frontend.xterm && t.session && t.session.open); })()`, 60, 300)
  if (!ok2) {
    throw new Error('terminal session never opened')
  }
  await sleep(1200)
}
