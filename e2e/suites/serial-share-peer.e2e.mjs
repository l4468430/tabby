// The other end of the `serial-share` suite: the second instance of the app, started by that suite
// in a profile of its own, connected to the COM port the first instance shares over 127.0.0.1, as
// RFC 2217 says. Typed into for real, what is typed going through both processes to the port; what
// the first instance gives the port to say on the terminal here; a baud rate and a line changed
// from here; and the sharing ending, which ends the session. The two instances cannot talk to each
// other: this one is told what to do by files in a folder both read (TABBY_TEST_MAILBOX).
//
//   TABBY_TEST_SHARE_RUN=1  the port is shared from the toolbar, and this one connects by the quick
//                           connect, as a client of any make could
//   TABBY_TEST_SHARE_RUN=2  the port is shared from its profile, with a word: this one comes
//                           without the word, with a wrong one, then with the right one (the
//                           profiles PEER-WRONG and PEER-RIGHT, in the config this suite is given)
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, sleep } from '../cdp-lib.mjs'

const [debugPort, shotDir] = process.argv.slice(2)
const page = await connect(debugPort)
const mailbox = process.env.TABBY_TEST_MAILBOX || join(shotDir, 'mailbox')
const RUN = Number(process.env.TABBY_TEST_SHARE_RUN || 1)
const CR = String.fromCharCode(13)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
const skipped = what => {
  console.log(`SKIP  ${what}`)
  page.close()
  process.exit(0)
}

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(1000)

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
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, modifiers = 0, text, wait = 300) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(wait)
}
/** How long until `test` gives true, asked every 100 ms; null when it does not within `ms` */
const within = async (test, ms) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await test()) return Date.now() - start
    await sleep(100)
  }
  return null
}
/** Puts a file in the folder the two instances read, and waits for one to come */
const put = (name, text = '') => writeFileSync(join(mailbox, name), String(text))
const waitFor = async (name, ms = 60000) => {
  const file = join(mailbox, name)
  const took = await within(() => existsSync(file), ms)
  return took === null ? null : readFileSync(file, 'utf8')
}

// the last serial tab opened
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const serialState = () => evaluate(`(() => { const t = ${TAB}; if (!t) return null; const s = t.session; return { open: !!s?.open, network: !!s?.network, port: t.profile.options.port, baudrate: s?.baudRate, title: t.displayTitle, waiting: t.waitingForDevice, dtr: s?.dtr } })()`)
const rows = () => evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return []; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines })()`)
const rowHas = async text => (await rows()).some(row => row.includes(text))
const sessionOpen = () => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`)
const toolbarButton = label => `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')].find(b => /^${label}$/.test(b.textContent.trim()))`
const selectorTitles = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
const openProfilePicker = async () => {
  const button = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === (ng.getComponent(document.querySelector('app-root')).leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label)`
  let open = false
  for (let attempt = 0; attempt < 3 && !open; attempt++) {
    await click(button, 1000)
    open = await evaluate(`/选择配置|Select profile/.test((document.querySelector('selector-modal input.form-control-lg')?.placeholder) ?? '')`)
  }
  if (!open) throw new Error('the profile picker did not open')
}
/**
 * Opens a tab for what is typed into the profile picker for real. Waits for the session to be open
 * or to have failed, and tells what the tab holds: a serial tab opened from a profile in the config
 * by `name`, or by the quick connect for `query` when no name is given.
 */
const openTab = async ({ name = null, query = null } = {}) => {
  const before = await evaluate(`document.querySelectorAll('serial-tab').length`)
  await openProfilePicker()
  if (name !== null) {
    const titles = await selectorTitles()
    const index = titles.indexOf(name)
    if (index < 0) throw new Error(`${name} is not in the list of the profiles: ${titles.join(' | ')}`)
    await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 800)
  } else {
    await page.type(query)
    await sleep(700)
    const offered = await evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`)
    const index = offered.findIndex(text => /快速连接|Quick connect|连接到|Connect to/.test(text) && /\(SERIAL\)/.test(text))
    if (index < 0) throw new Error(`the serial quick connect is not offered for ${query}: ${offered.join(' | ')}`)
    await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 800)
  }
  const opened = await within(() => evaluate(`document.querySelectorAll('serial-tab').length > ${before}`), 8000)
  if (opened === null) throw new Error('no tab was opened')
  // open, or said why it could not be: one or the other within the time
  await within(async () => (await rows()).length > 0, 8000)
  await sleep(500)
  return serialState()
}
const changeTo = async text => {
  await click(toolbarButton('更改波特率|Change baud rate'), 500)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await typeText(text)
  await sleep(400)
  await key('Enter', 'Enter', 13, 0, CR)
  await sleep(1200)
  return serialState()
}

// ---- the first instance has the port shared -------------------------------------------------------------------------
const told = await waitFor('a-ready')
if (told === null) skipped('the other instance did not say the port was shared in time')
const sharePort = told.trim()
const address = `127.0.0.1:${sharePort}`

if (RUN === 2) {
  // ---- a server with a word: without it, and with a wrong one, the client is not let in ---------------------
  const without = await openTab({ query: `rfc2217://${address}` })
  await within(() => rowHas('口令'), 5000)
  expect('PEER-1: a client without the word is not let in: the tab says that the server asks for one', [without, await rows()], ([state, list]) => state.open === false && list.some(row => /要求口令|asks for a word/.test(row)))
  const wrong = await openTab({ name: 'PEER-WRONG' })
  await within(() => rowHas('口令'), 5000)
  expect('PEER-2: and one with a wrong word is not either, the word being asked of it', [wrong, await rows()], ([state, list]) => state.open === false && list.some(row => /要求口令|asks for a word/.test(row)))
  put('b-wrong-tried')
  const right = await openTab({ name: 'PEER-RIGHT' })
  expect('PEER-3: with the right word the port is opened, as a port on another machine is', right, state => state.open === true && state.network === true && state.title === `${address} @ 115200`)
  put('b-open')
  await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
  await typeText('sesame opened')
  await key('Enter', 'Enter', 13, 0, CR)
  put('b-typed', 'sesame opened\r')
} else {
  const state = await openTab({ query: `rfc2217://${address}@115200` })
  expect('PEER-1: the shared port is opened by the quick connect, as a port on another machine is', state, s => s.open === true && s.network === true && s.port === `rfc2217://${address}` && s.title === `${address} @ 115200`)
  put('b-open')

  // ---- typed for real: it goes to the port of the first instance, through both ------------------------------------
  await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
  await typeText('hello from B')
  await key('Enter', 'Enter', 13, 0, CR)
  put('b-typed', 'hello from B\r')

  // ---- what the first instance gives the port to say ----------------------------------------------------------------
  const sent = await waitFor('a-sent')
  const took = sent === null ? null : await within(() => rowHas('FROM-DEVICE'), 5000)
  expect(`PEER-2: what the first instance gives its port to say is on the terminal here (${took === null ? 'not within the time' : `within ${took} ms`}; given to the port there, as nothing is wired to COM1)`, await rows(), list => list.some(row => row.includes('FROM-DEVICE')))

  // ---- changed from here: a rate, then a line -------------------------------------------------------------------------
  const changed = await changeTo('9600')
  expect('PEER-3: a rate chosen here is taken: the tab is named after it, and the port stays open', changed, s => s.open === true && s.baudrate === 9600 && s.title === `${address} @ 9600`)
  put('b-rate', '9600')
  await click(toolbarButton('DTR'), 700)
  expect('PEER-4: the DTR button, clicked, lowers the line as far as this side is told, and the button says so', [await serialState(), await evaluate(`(${toolbarButton('DTR')})?.classList.contains('btn-info')`)], ([state, lit]) => state.dtr === false && lit === false)
  put('b-dtr', 'false')
}

// ---- the sharing ends: the session ends, and no device is waited for ----------------------------------------------------
if (RUN === 1) {
  const closing = await waitFor('a-closing')
  if (closing === null) expect('PEER-4b: the first instance said it would close its tab in time', false, true)
}
const took = await within(async () => !(await sessionOpen()), 15000)
expect(`PEER-5: the sharing ending ends the session (${took === null ? 'not within the time' : `within ${took} ms`})`, [await serialState(), await rows()], ([state, list]) => state !== null && state.open === false && state.waiting === false && list.some(row => /关闭了连接|closed the connection/.test(row)))
await page.shot(`${shotDir}/serial-share-peer.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
