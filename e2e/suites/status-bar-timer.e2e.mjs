// The status bar stops reading its entries when it is hidden, and shows them right
// again when it is back, however often it is hidden and shown; and it still works as before.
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

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(800)
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  return true;
})()`)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(1500)

// Count the readings of the bar: each one asks the session tools how long the session has been
// connected, for the entry at the left; so that is what is counted.
const wired = await page.evaluate(`(() => {
  const el = document.querySelector('session-tools-compose-bar');
  const tools = ng.getComponent(el).tools;
  if (typeof tools.connectedFor !== 'function') return { ok: false, why: 'no connectedFor' };
  window.__reads = 0;
  const orig = tools.connectedFor.bind(tools);
  tools.connectedFor = tab => { window.__reads++; return orig(tab) };
  return { ok: true };
})()`)
console.log('        wiring:', JSON.stringify(wired))
expect('SB-0: the reading of the status bar can be counted', wired.ok, true)

const readsOver = async ms => {
  await page.evaluate(`(() => { window.__reads = 0; return true })()`)
  await sleep(ms)
  return page.evaluate(`window.__reads`)
}
const setShow = async value => {
  await page.evaluate(`(async () => { const c = ng.getComponent(document.querySelector('app-root')).config; c.store.appearance.showStatusBar = ${value}; await c.save(); return true })()`)
  await sleep(500)
}

// shown: read about twice a second
const shownReads = await readsOver(2200)
expect('SB-1: while shown, the bar is read about twice a second, by one timer', shownReads, n => n >= 4 && n <= 5)

// hidden: not at all
await setShow(false)
expect('SB-2: hidden, the bar is gone from the window', await page.evaluate(`!!document.querySelector('status-bar')`), false)
const hiddenReads = await readsOver(2200)
expect('SB-3: and nothing is read for it any more: its timer stopped with it (it went on for good before)', hiddenReads, 0)

// hidden and shown five times over: still one timer's worth of readings
for (let i = 0; i < 5; i++) {
  await setShow(true)
  await setShow(false)
}
await setShow(true)
const afterFive = await readsOver(2200)
expect('SB-4: hidden and shown five times over, the bar is back and is read by one timer still, not six', afterFive, n => n >= 4 && n <= 5)
expect('SB-5: and there is one bar in the window', await page.evaluate(`document.querySelectorAll('status-bar').length`), 1)

// the bar still works: its entries are there, and a click on one is not lost
const items = await page.evaluate(`[...document.querySelectorAll('status-bar .status-bar-item')].map(e => e.textContent.trim())`)
expect('SB-6: the bar shows its entries again', items, list => list.some(t => /日志|Log/.test(t)) && list.some(t => /UTF-8/.test(t)))
const itemState = () => page.evaluate(`(() => { const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(i => /日志|Log/.test(i.textContent)); return el ? { text: el.textContent.trim(), cls: el.className } : null })()`)
const before = await itemState()
const r = await page.evaluate(`(() => { const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(i => /日志|Log/.test(i.textContent)); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
await sleep(900)
const after = await itemState()
expect('SB-7: a click on an entry still does its work', { before: before && before.text, after: after && after.text, cls: after && after.cls }, v => /○/.test(v.before) && /●/.test(v.after) && /recording/.test(v.cls))
await page.shot(`${shotDir}/m4-01-statusbar.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
