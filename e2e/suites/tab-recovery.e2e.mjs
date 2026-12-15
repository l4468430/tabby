// What a terminal tab keeps across the app being started again: its history. The app is started twice
// in a row in one profile (TABBY_TEST_LAUNCHES=2, see e2e/run.mjs). In the first start a tab is
// opened on a real connection, a telnet one to a small server of this suite's own, on
// 127.0.0.1:18599 (TABBY_TEST_TELNET_PORT), that stands in for the host an SSH tab goes to, there
// being no SSH server to test against. The profile has "clear service messages on connect" on, as SSH
// profiles have by default, and that clearing is what took the history: restored as the tab was
// reopened, it was cleared the moment the connection was open. Commands are typed for real; the
// window is then closed as the user closes it, the connection still open and the app saving its
// tabs. In the second start the tab is back and connects again: its history is to be there still,
// with what the new connection prints after it, and the messages of the connection gone as before.
// The suite is run twice. In the second run the server is gone as the second start begins
// (TABBY_TEST_HOST_AWAY_FIRST=1), as a host is away when the network is not up yet: the connection
// is refused, the tab keeps its history, and is connected by its retries once the server is back.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const launch = Number(process.env.TABBY_TEST_LAUNCH || 1)
const SERVER_PORT = Number(process.env.TABBY_TEST_TELNET_PORT || 18599)
const awayAtFirst = process.env.TABBY_TEST_HOST_AWAY_FIRST === '1'
const stopFile = join(tmpdir(), 'tabby-e2e', `telnet-echo-${SERVER_PORT}.stop`)
/** What is typed in the first start, and what the server answers each with */
const SAID = ['the first line kept', 'the second line kept', 'the third line kept']
/** The line that tells where the history that was put back ends, in either catalog */
const MARK = /History restored|历史已恢复|歷史已恢復/

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

for (let i = 0; i < 100; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(800)

const evaluate = expr => page.evaluate(expr)
const center = async expr => evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
const click = async (expr, wait = 400) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr.slice(0, 160)} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
}
/** The tab under test: the last one of its kind, as it is the one just opened */
const TAB = `(() => { const els = document.querySelectorAll('telnet-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
/** The rows of what the tab shows, from the top of its buffer, each as it reads */
const TEXTS = `(() => { const t = ${TAB}; if (!t?.frontend?.xterm) return null; const b = t.frontend.xterm.buffer.active; const rows = []; for (let i = 0; i < b.length; i++) rows.push(b.getLine(i)?.translateToString(true) ?? ''); return JSON.stringify(rows) })()`
const texts = async () => JSON.parse(await evaluate(TEXTS))
const isOpen = () => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`)
/** How long until what `test` gives holds, asked every 100 ms; null when it does not within `ms` */
const within = async (test, ms) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await test()) return Date.now() - start
    await sleep(100)
  }
  return null
}
/** The rows that hold what `pattern` is found in */
const rowsWith = async pattern => (await texts()).filter(row => pattern.test(row))
/** The rows after the line that marks the end of the history put back, from the second start on */
const rowsAfterMark = async pattern => {
  const rows = await texts()
  const mark = rows.findIndex(row => MARK.test(row))
  return mark < 0 ? [] : rows.slice(mark + 1).filter(row => pattern.test(row))
}
/** Whether anything listens on the port of the echo server: nothing does when the connection is refused */
const listening = async () => {
  try {
    await fetch(`http://127.0.0.1:${SERVER_PORT}/`, { signal: AbortSignal.timeout(700) })
    return true
  } catch (error) {
    return error.cause?.code !== 'ECONNREFUSED'
  }
}
/** Whether the app is still listened to on its port for the suites */
const appThere = async () => {
  try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(700) })
    return true
  } catch {
    return false
  }
}
/** Starts the server of the suite, which listens on the port of its own; tells once it does, or throws */
const startServer = async () => {
  spawn(process.execPath, [fileURLToPath(new URL('../telnet-echo-server.mjs', import.meta.url)), String(SERVER_PORT), stopFile], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  // the server ends once the stop file is there; it starts by removing what is left of one
  const up = await within(listening, 10000)
  if (up === null) throw new Error('the echo server of the suite did not come up')
  await sleep(300)
}
/** Ends the server of the suite, and tells once it no longer listens */
const endServer = async () => {
  mkdirSync(join(stopFile, '..'), { recursive: true })
  writeFileSync(stopFile, '')
  await within(async () => !(await listening()), 5000)
}

if (launch === 1) {
  // ---- the first start: the tab is opened, history is made, and the window is closed ---------------------
  if (await listening()) {
    console.log('SKIP  something else listens on the port of the echo server')
    page.close()
    process.exit(0)
  }
  await startServer()

  const button = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === (ng.getComponent(document.querySelector('app-root')).leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label)`
  let listed = false
  for (let attempt = 0; attempt < 3 && !listed; attempt++) {
    await click(button, 1000)
    listed = await evaluate(`!![...document.querySelectorAll('selector-modal .list-group-item .title')].find(e => e.textContent.trim() === 'ECHO')`)
  }
  if (!listed) throw new Error('the profile picker did not offer the ECHO profile')
  await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => (e.querySelector('.title')?.textContent ?? '').trim() === 'ECHO')`, 1000)
  const opened = await within(isOpen, 15000)
  await within(async () => (await rowsWith(/ECHO SERVER ready/)).length > 0, 5000)
  const banners = (await rowsWith(/ECHO SERVER ready/)).length
  expect(`REC-1: in the first start the tab connects to the server (${opened === null ? 'it did not' : `within ${opened} ms`})`, [opened !== null, banners], ([open, found]) => open && found === 1)
  await evaluate(`(() => { ${TAB}.frontend.focus(); return true })()`)
  for (const said of SAID) {
    await page.type(said)
    await page.enter()
    await within(async () => (await rowsWith(new RegExp(`you said: ${said}`))).length > 0, 5000)
  }
  const typed = (await rowsWith(/^you said: /)).map(row => row.replace(/^you said: /, ''))
  expect('REC-2: what is typed for real is in the tab, answered by the server', typed, rows => JSON.stringify(rows) === JSON.stringify(SAID))
  await page.shot(`${shotDir}/tab-recovery-before.png`)

  // The window is closed as the user closes it, the connection still open. The app asks first: the
  // box is the system's own window, which nothing sent through the DevTools protocol reaches, so
  // its answer is set here, as other suites set it. It is answered a moment after it is asked, for
  // the question to be read before the page goes with the window. The tab is on an open connection,
  // so the app saves what it shows while the connection is open.
  await evaluate(`(() => { const bar = document.querySelector('session-tools-compose-bar'); const platform = bar && ng.getComponent(bar).tools.platform; if (!platform) return false; window.__asked = null; platform.showMessageBox = async options => { window.__asked = options; await new Promise(resolve => setTimeout(resolve, 1500)); return { response: 0 } }; return true })()`)
  await evaluate(`(() => { ng.getComponent(document.querySelector('app-root')).app.closeWindow(); return true })()`).catch(() => null)
  const asked = await within(() => evaluate(`!!window.__asked`), 10000)
  const question = asked === null ? '' : await evaluate(`String(window.__asked?.message ?? '')`)
  const ended = await within(async () => !(await appThere()), 20000)
  expect(`REC-3: closing the window with the connection open asks about it first, as it does for the user, and ends the app (${question ? `asked: "${question}"` : 'it did not ask'}; ${ended === null ? 'the app did not end' : `ended within ${ended} ms`})`, [question, ended], ([askedAbout, ms]) => askedAbout.includes('127.0.0.1') && ms !== null)
  page.close()
  // in the run of a host away at first, the server is not to be there as the app starts again
  if (awayAtFirst) await endServer()
  console.log(`\ndone: ${failures} failed`)
  process.exit(failures ? 1 : 0)
}

// ---- the second start: the tab is back, connects again, and its history is to be there still ------------------
try {
  if (awayAtFirst) {
    // The server was ended as the first start ended: the connection is refused, and the tab tries
    // again by itself, as it is set to. Its history is to stay on it meanwhile.
    const refused = await within(() => evaluate(`(() => { const t = ${TAB}; if (!t?.frontend?.xterm) return false; const b = t.frontend.xterm.buffer.active; for (let i = 0; i < b.length; i++) { if (/ECONNREFUSED/.test(b.getLine(i)?.translateToString(true) ?? '')) return true } return false })()`), 10000)
    const openMeanwhile = await isOpen()
    const keptMeanwhile = (await texts()).map(row => row.replace(/^.*you said: /, 'you said: '))
    await page.shot(`${shotDir}/tab-recovery-host-away.png`)
    expect(`REC-4: the tab is back with its history on it while the server is away and the connection refused (${refused === null ? 'no refused connection was seen' : `a refused connection seen within ${refused} ms`}; ${openMeanwhile ? 'connected' : 'not connected'})`, [refused !== null, openMeanwhile, keptMeanwhile], ([seen, open, shown]) => seen && !open && SAID.every(said => shown.includes(`you said: ${said}`)))
    await startServer()
    const retried = await within(isOpen, 30000)
    expect(`REC-4b: and it is connected by its own retries once the server is back (${retried === null ? 'it was not' : `within ${retried} ms`})`, retried, ms => ms !== null)
  } else {
    const open = await within(isOpen, 20000)
    expect(`REC-4: the tab is back and connects again on its own (${open === null ? 'it did not' : `within ${open} ms`})`, open, ms => ms !== null)
  }
  // the banner in the history put back is the first connection's; the new one's is waited for after the mark
  const newBanner = await within(async () => (await rowsAfterMark(/ECHO SERVER ready/)).length > 0, 10000)
  await sleep(1500)
  const rows = await texts()
  await page.shot(`${shotDir}/tab-recovery-after.png`)
  expect('REC-5: the history of the first start is in the tab still, every line of it', rows.map(row => row.replace(/^.*you said: /, 'you said: ')), shown => SAID.every(said => shown.includes(`you said: ${said}`)))
  const lastKept = rows.findIndex(row => row.includes(`you said: ${SAID[2]}`))
  const marked = rows.findIndex(row => MARK.test(row))
  expect('REC-6: a line tells where the history that was put back ends', [lastKept, marked], ([kept, mark]) => kept >= 0 && mark > kept)
  const saidOnClose = rows.filter(row => /session closed|Press any key|按任意鍵|按任意键/i.test(row))
  expect('REC-7: what the app writes as a tab closes is not in that history: the tab was saved before it was closed', saidOnClose, left => left.length === 0)
  const banner = rows.findIndex((row, i) => i > marked && row.includes('ECHO SERVER ready'))
  expect(`REC-8: what the new connection prints comes after the history (${newBanner === null ? 'no banner of it was seen' : `seen within ${newBanner} ms`})`, [marked, banner, rows.length], ([mark, after, count]) => mark >= 0 && after > mark && count > after)
  const messages = rows.filter(row => /^\s*Telnet\s|Reconnecting in|秒后重新连接/i.test(row))
  expect('REC-9: and the messages of the connection, of the attempts it took too, are cleared as before, not left between the history and the new output', messages, left => left.length === 0)
  await evaluate(`(() => { ${TAB}.frontend.focus(); return true })()`)
  await page.type('typed after the restart')
  await page.enter()
  const answered = await within(async () => (await rowsAfterMark(/^.*you said: typed after the restart/)).length > 0, 5000)
  expect(`REC-10: the tab goes on working: what is typed after the restart is answered (${answered === null ? 'not within the time' : `within ${answered} ms`})`, answered, ms => ms !== null)
  await page.shot(`${shotDir}/tab-recovery-after-typing.png`)
} finally {
  // the server of the suite ends, whatever came of the checks
  await endServer()
}

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
