// Verifies serial tabs are named after their PORT (not the driver description) in the tab header and status bar.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// A slow start leaves the page without its `ng` for a while: probe until the app is up
for (let i = 0; i < 80; i++) {
  const up = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (up) break
  await sleep(300)
}
await sleep(1200)

/** A real click on the middle of an element */
const clickAt = async expr => {
  const r = await page.evaluate(`(() => { const el = (${expr}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
  if (!r) throw new Error(`not there: ${expr}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}

// Open "配置和连接" (the profile picker) exactly as a user does: click the toolbar button
const btnIdx = await page.evaluate(`(() => {
  const root = ng.getComponent(document.querySelector('app-root'));
  const label = (root.leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label;
  return [...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === label);
})()`)
const rect = await page.evaluate(`(() => {
  const el = document.querySelectorAll('button.btn-tab-bar')[${btnIdx}];
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
await sleep(400)

const listed = await page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
console.log('        profile list:', JSON.stringify(listed))
if (!listed.some(x => /^COM\d+/.test(x))) {
  console.log('SKIP  no serial port on this machine to name')
  page.close()
  process.exit(0)
}
expect('SER-1: Profile picker names serial ports "COMx — <manufacturer>" with NO device instance path', listed, l =>
  Array.isArray(l) && l.some(x => /^COM\d+/.test(x)) &&
  !l.some(x => /^COM\d+.*&\d+/.test(x) || /^COM\d+.*\d&[0-9A-F]+&/i.test(x)))

// Click a port with the real mouse: the one TABBY_TEST_SERIAL_BUSY names, a port another program has
// open (say COM11), to read the message for a port in use off the first tab; else the first of them
const busy = (process.env.TABBY_TEST_SERIAL_BUSY || '').trim()
const isBusy = x => !!busy && new RegExp(`^${busy}\\b`, 'i').test(x)
const idx = listed.findIndex(isBusy) >= 0 ? listed.findIndex(isBusy) : listed.findIndex(x => /^COM\d+/.test(x))
const itemRect = await page.evaluate(`(() => {
  const el = document.querySelectorAll('selector-modal .list-group-item')[${idx}];
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: itemRect.x, y: itemRect.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: itemRect.x, y: itemRect.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: itemRect.x, y: itemRect.y, button: 'left', clickCount: 1 })
// A baud rate may be asked for. It is typed rather than clicked: the list of rates is longer than
// the list can show in this small window, and the row of 115200 is cut at its lower edge, where a
// click at the row's middle would land on the backdrop behind the list and close the list.
await sleep(900)
const baudAsked = await page.evaluate(`!!document.querySelector('selector-modal')`)
if (baudAsked) {
  const CR = String.fromCharCode(13)
  for (const ch of '115200') {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
  await sleep(300)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: CR })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}
await page.until(`!!document.querySelector('serial-tab')`, 40, 250)
await sleep(3500)

const shown = await page.evaluate(`(() => {
  const headers = [...document.querySelectorAll('tab-header')].map(t => t.textContent.replace(/\\s+/g, ' ').trim());
  const serialHeader = headers.find(h => /COM\\d+|Prolific|串口|Serial/i.test(h)) || null;
  const statusConn = [...document.querySelectorAll('status-bar .status-bar-item')]
    .map(i => i.textContent.replace(/\\s+/g, ' ').trim())
    .find(s => /串口|Serial|COM\\d+|Prolific/i.test(s)) || null;
  return { serialHeader, statusConn, allHeaders: headers };
})()`)
console.log('        shown:', JSON.stringify(shown))
expect('SER-2: Tab header shows the COM port, with NO driver description or instance path', shown.serialHeader, t =>
  !!t && /COM\d+/.test(t) && !/Prolific|wch\.cn|\d&[0-9A-F]+&/i.test(t))
expect('SER-3: Status bar shows the COM port, with NO driver description or instance path', shown.statusConn, s =>
  !!s && /COM\d+/.test(s) && !/Prolific|wch\.cn|\d&[0-9A-F]+&/i.test(s))
// What the terminals of the serial tabs hold, in the order they are in the window
const texts = () => page.evaluate(`[...document.querySelectorAll('serial-tab')].map(el => {
  const t = ng.getComponent(el);
  let buf = null;
  try { buf = t.frontend.xterm.buffer.active } catch { buf = null }
  let all = '';
  if (buf) for (let i = 0; i < buf.length; i++) all += (buf.getLine(i)?.translateToString(true) || '') + String.fromCharCode(10);
  return { open: !!t.session?.open, all: all.replace(/\\s+/g, ' ').trim() };
})`)
const saysInUse = m => !!m && /占用|被其他程序|in use|another program/i.test(m.all) && !/dialout/i.test(m.all)

// The message for a port in use. The test does not depend on another program holding the port: when
// the port opened, a second tab for it finds it in use, held by the first.
let tabs = await texts()
let refused = tabs.filter(t => !t.open)[0]
if (!refused) {
  await clickAt(`document.querySelectorAll('button.btn-tab-bar')[${btnIdx}]`)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await sleep(400)
  // The port is looked up by name again: since it was opened, the list also offers it among the
  // recent ones, and what stood at its place is another entry now.
  const portName = /^COM\d+/.exec(listed[idx])[0]
  const againIdx = await page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].findIndex(e => { const t = e.textContent.trim(); return t.startsWith(${JSON.stringify(portName)}) && !/@/.test(t) })`)
  await clickAt(`document.querySelectorAll('selector-modal .list-group-item')[${againIdx}]`)
  await sleep(900)
  // the rate was kept from the first time; should the list ask again all the same, it is answered
  if (await page.evaluate(`!!document.querySelector('selector-modal')`)) {
    for (const ch of '115200') {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
      await sleep(25)
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: String.fromCharCode(13) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  await page.until(`document.querySelectorAll('serial-tab').length >= 2`, 40, 250)
  await sleep(3500)
  tabs = await texts()
  refused = tabs.filter(t => !t.open)[0]
  console.log(`        the port opened at first; of ${tabs.length} tabs, ${tabs.filter(t => t.open).length} hold it open, and the other says: ${JSON.stringify((refused && refused.all || '').slice(0, 160))}`)
  expect('SER-4a: one port is held by one tab only', tabs.filter(t => t.open).length, 1)
} else {
  console.log(`        the port was held by another program; the tab says: ${JSON.stringify(refused.all.slice(0, 160))}`)
}
expect('SER-4: Opening a port that is in use says so, and NOT "permission denied / dialout"', refused, saysInUse)
await page.shot(`${shotDir}/serial-port-naming.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
