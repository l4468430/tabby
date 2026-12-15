// The serial plugin, on a real COM port of this machine, with real mouse and keyboard: a custom
//  baud rate in the prompt and in the toolbar, cancel, remember, local echo, tab title, and waiting
//  for a device that was unplugged. Skipped when no port is free.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const CR = String.fromCharCode(13), LF = String.fromCharCode(10)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(800)

// the last serial tab opened: earlier ones a port would not open for may still be there
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const center = async expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
const click = async (expr, wait = 300) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
  return r
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, modifiers = 0, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
const openProfilePicker = async () => {
  const idx = await page.evaluate(`(() => { const root = ng.getComponent(document.querySelector('app-root')); const label = (root.leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label; return [...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === label) })()`)
  await click(`document.querySelectorAll('button.btn-tab-bar')[${idx}]`)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await sleep(400)
}
const pickerItems = () => page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
const pickPort = async name => {
  await openProfilePicker()
  const items = await pickerItems()
  const index = items.findIndex(t => t.startsWith(name))
  if (index < 0) throw new Error(`${name} is not in the list: ${items.join(' | ')}`)
  // the baud rate is asked for next, unless this port was opened before
  await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 600)
  return page.until(`!!document.querySelector('selector-modal')`, 20, 150)
}
const selectorTexts = () => page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`)
const serialState = () => page.evaluate(`(() => { const t = ${TAB}; if (!t) return null; return { open: !!t.session?.open, port: t.profile.options.port, baudrate: t.profile.options.baudrate, inputMode: t.profile.options.inputMode, title: t.displayTitle, waiting: t.waitingForDevice, byHand: t.isDisconnectedByHand } })()`)
const errorsShown = () => page.evaluate(`[...document.querySelectorAll('.toast-error, .toast-danger')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`)
const toolbarButton = label => `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')].find(b => /${label}/.test(b.textContent))`

// The ports of this machine in the order the picker lists them, less those TABBY_TEST_SERIAL_SKIP names
// (say COM11,COM12): a port another program has open, as the user's own Tabby may, gives way to the next
await openProfilePicker()
const skip = (process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
const candidates = (await pickerItems()).map(t => /^COM\d+/.exec(t)?.[0]).filter(Boolean).filter(p => !skip.includes(p.toUpperCase()))
await key('Escape', 'Escape', 27)
await sleep(400)
console.log('        ports to try:', candidates.join(', ') || '(none)')
if (!candidates.length) {
  console.log('SKIP  no serial port on this machine is free to test with')
  page.close()
  process.exit(0)
}

// ---- BAUD-1: the prompt takes a rate that is not on the list, as the last entry of what was typed
let com = null
let asked = false
for (const candidate of candidates) {
  asked = await pickPort(candidate)
  if (asked) { com = candidate; break }
  await page.evaluate(`(async () => { const root = ng.getComponent(document.querySelector('app-root')); const t = ${TAB}; if (t) await root.app.closeTab(root.app.tabs.includes(t) ? t : t.parent, true); return true })()`)
  await sleep(600)
}
if (!com) {
  console.log('SKIP  no port asked for a baud rate')
  page.close()
  process.exit(0)
}
if (asked) {
  await typeText('250000')
  await sleep(500)
  const typed = await selectorTexts()
  expect('BAUD-1: a rate that is not on the list can be typed into the prompt, and is offered with what was typed', typed, list => list.some(t => /250000/.test(t) && /其他|Other/.test(t)))
  // ---- BAUD-2: dismissing the prompt opens nothing, and nothing goes wrong
  await key('Escape', 'Escape', 27)
  await sleep(700)
  expect('BAUD-2: dismissing the baud rate prompt opens no tab', await page.evaluate(`!!document.querySelector('serial-tab')`), false)
}

// ---- open one of the ports, at a rate every port can do; one that will not open gives way to the next
let open = false
let state = null
for (const candidate of candidates) {
  const askedRate = await pickPort(candidate)
  if (askedRate) {
    await typeText('115200')
    await key('Enter', 'Enter', 13, 0, CR)
  }
  open = await page.until(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`, 30, 250)
  state = await serialState()
  if (open) {
    com = candidate
    break
  }
  const said = await page.evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return ''; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines.slice(-2).join(' | ').slice(0, 220) })()`)
  console.log(`        ${candidate} did not open: ${said}`)
  await page.evaluate(`(async () => { const root = ng.getComponent(document.querySelector('app-root')); const t = ${TAB}; if (t) await root.app.closeTab(root.app.tabs.includes(t) ? t : t.parent, true); return true })()`)
  await sleep(600)
}
if (!open) {
  console.log('SKIP  no serial port on this machine could be opened by this test')
  page.close()
  process.exit(0)
}
expect('SER-0: the port opened from the prompt', state, s => s.open && s.baudrate === 115200 && s.port === com)

// ---- ECHO: the toolbar toggle shows what is typed, and takes effect at once
expect('SER-1: the toolbar has an ECHO button, off to begin with', await page.evaluate(`(() => { const b = ${toolbarButton('ECHO')}; return b ? { present: true, on: b.classList.contains('btn-info') } : { present: false } })()`), { present: true, on: false })
await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
await typeText('n')
await sleep(300)
const typedUnseen = await page.evaluate(`(() => { const t = ${TAB}; const b = t.frontend.xterm.buffer.active; return (b.getLine(b.baseY + b.cursorY)?.translateToString(true) || '') })()`)
await click(toolbarButton('ECHO'))
expect('SER-2: ECHO on: the mode is set, and the button shows it', { state: await serialState(), btn: await page.evaluate(`(${toolbarButton('ECHO')}).classList.contains('btn-info')`) }, r => r.state.inputMode === 'local-echo' && r.btn === true)
await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
await typeText('x')
await sleep(300)
const typedSeen = await page.evaluate(`(() => { const t = ${TAB}; const b = t.frontend.xterm.buffer.active; return (b.getLine(b.baseY + b.cursorY)?.translateToString(true) || '') })()`)
await click(toolbarButton('ECHO'))
expect('SER-3: what is typed is on the line with local echo on, and was not with it off', { off: typedUnseen, on: typedSeen }, r => !r.off.includes('n') && r.on.includes('x'))
expect('SER-4: ECHO off again: the mode is cleared without reconnecting', await serialState(), s => s.inputMode === null && s.open === true)
await page.shot(`${shotDir}/m1-01-serial-toolbar.png`)

// ---- TITLE: a title sent by the device does not replace the port
await page.evaluate(`(() => { ${TAB}.session.emitOutput(Buffer.from('\\x1b]2;A title from the device\\x07', 'latin1')); return true })()`)
await sleep(500)
expect('SER-5: a title sent by the device does not replace the port in the tab title', (await serialState()).title, `${com} @ 115200`)

// ---- CHANGE: cancel keeps everything; a new rate is applied, kept as the port's rate, and shown
await click(toolbarButton('更改波特率|Change baud rate'), 500)
await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
await typeText('250000')
await sleep(500)
expect('SER-6: the toolbar prompt takes a rate that is not on the list too', await selectorTexts(), list => list.some(t => /250000/.test(t) && /其他|Other/.test(t)))
await key('Escape', 'Escape', 27)
await sleep(600)
state = await serialState()
expect('SER-7: cancelling the prompt leaves the port open at its rate, with nothing complained', state, s => s.open && s.baudrate === 115200)
expect('SER-8: and no error was shown', await errorsShown(), list => list.length === 0)

const changeTo = async text => {
  await click(toolbarButton('更改波特率|Change baud rate'), 500)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await typeText(text)
  await sleep(400)
  await key('Enter', 'Enter', 13, 0, CR)
  await sleep(900)
  return { state: await serialState(), errors: await errorsShown() }
}
const to9600 = await changeTo('9600')
expect('SER-9: a rate from the list is applied, shown in the title, and the port stays open', to9600, r => r.errors.length === 0 && r.state.open && r.state.baudrate === 9600 && r.state.title === `${com} @ 9600`)
expect('SER-10: the new rate is kept as the one the port is opened with from now on', await page.evaluate(`JSON.parse(window.localStorage.getItem('serialLastBaudRates') || '{}')[${JSON.stringify(com)}]`), 9600)

const custom = await changeTo('250000')
expect('SER-11: a rate that is not on the list is applied when the port can do it, and refused without closing the port when it cannot', custom, r => r.state.open && (r.state.baudrate === 250000 && r.errors.length === 0 || r.state.baudrate === 9600 && r.errors.length > 0))
console.log(`        ${com} at 250000: ${custom.state.baudrate === 250000 ? 'accepted' : 'refused by the port'}`)
await changeTo('115200')
expect('SER-12: back at 115200 for the rest', (await serialState()).baudrate, 115200)

// ---- UNPLUG: the device gone, the tab waits for it and opens the port again once it is back
await page.evaluate(`(() => { ${TAB}.deviceIsBack = async () => false; return true })()`)
await page.evaluate(`(async () => { await ${TAB}.session.destroy(); return true })()`)
await page.until(`(() => ${TAB}?.waitingForDevice === true)()`, 20, 150)
expect('SER-13: when the session ends with the device gone, the tab waits for the device', await serialState(), s => s.waiting === true && s.open === false)
expect('SER-14: the toolbar says so, with a way to stop waiting', await page.evaluate(`([...document.querySelectorAll('serial-tab terminal-toolbar')].at(-1)?.textContent || '').replace(/\\s+/g, ' ')`), text => /等待|Waiting/.test(text) && /取消|Cancel/.test(text))
await page.shot(`${shotDir}/m1-02-waiting-for-device.png`)
// while waiting, a poll sees the device gone, and nothing is reopened
await sleep(2600)
expect('SER-15: it keeps waiting while the device is gone', (await serialState()).waiting, true)
await page.evaluate(`(() => { ${TAB}.deviceIsBack = async () => true; return true })()`)
open = await page.until(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`, 30, 250)
expect('SER-16: once the device is back the port is opened again, and the tab stops waiting', await serialState(), s => s.open === true && s.waiting === false)

// ---- a session that ends while the device is still there is left to the usual handling
await page.evaluate(`(() => { ${TAB}.deviceIsBack = async () => true; return true })()`)
await page.evaluate(`(async () => { await ${TAB}.session.destroy(); return true })()`)
await sleep(2800)
expect('SER-17: with the device still there, the tab does not wait for it', (await serialState()).waiting, false)

// ---- and one ended by hand does not either
await page.evaluate(`(async () => { await ${TAB}.reconnect(); return true })()`)
await page.until(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`, 40, 250)
await page.evaluate(`(async () => { ${TAB}.deviceIsBack = async () => false; await ${TAB}.disconnect(); return true })()`)
await sleep(2600)
state = await serialState()
expect('SER-18: disconnected by hand, the tab does not wait for the device even when it is gone', state, s => s.open === false && s.waiting === false && s.byHand === true)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
