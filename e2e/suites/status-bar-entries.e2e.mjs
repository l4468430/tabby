// Regression: every clickable status-bar entry still works after the trackBy change, classes are
// applied in place (not lost), and the encoding picker still opens quickly.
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

await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready); })()`, 60, 300)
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

const center = async matcher => page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(${matcher});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`)
const clickAt = async r => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(250)
}
const itemState = matcher => page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(${matcher});
  return el ? { text: el.textContent.trim(), cls: el.className, tooltip: el.getAttribute('ng-reflect-ngb-tooltip') } : null;
})()`)

// SB-1: the connected-time entry keeps one element while its text ticks (identity is stable)
const connRect = await center(`i => /clink|本地|Local/.test(i.textContent)`)
await page.evaluate(`(() => { window.__connEl = [...document.querySelectorAll('status-bar .status-bar-item')].find(i => /clink|本地|Local/.test(i.textContent)); return true })()`)
await sleep(1600)
const sameEl = await page.evaluate(`(() => { const now = [...document.querySelectorAll('status-bar .status-bar-item')].find(i => /clink|本地|Local/.test(i.textContent)); return now === window.__connEl })()`)
expect('SB-1: the connection entry keeps the same element while its time ticks', sameEl, true)

// SB-2: tooltip text stays bound on the in-place element
const enc = await itemState(`i => i.textContent.trim() === 'UTF-8'`)
expect('SB-2: UTF-8 entry keeps its tooltip binding', enc, e => !!e && /编码|encoding/i.test(e.tooltip || ''))

// SB-3: log toggle flips the red "recording" class in place, and back
const logRect = await center(`i => /日志|Log/.test(i.textContent)`)
const before = await itemState(`i => /日志|Log/.test(i.textContent)`)
await clickAt(logRect)
await sleep(700)
const afterOn = await itemState(`i => /日志|Log/.test(i.textContent)`)
expect('SB-3: clicking the log entry turns recording on (red class + ● prefix)', afterOn, s => /recording/.test(s.cls) && /●/.test(s.text))
await clickAt(logRect)
await sleep(700)
const afterOff = await itemState(`i => /日志|Log/.test(i.textContent)`)
expect('SB-4: clicking it again turns recording off', afterOff, s => !/recording/.test(s.cls) && /○/.test(s.text))
void before

// SB-5: encoding picker opens on a normal click
const encRect = await center(`i => i.textContent.trim() === 'UTF-8'`)
const t0 = Date.now()
await clickAt(encRect)
await page.until(`!!document.querySelector('selector-modal')`, 40, 25)
const ms = Date.now() - t0
expect('SB-5: encoding picker opens promptly on click', ms, v => v < 400)
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await page.until(`!document.querySelector('selector-modal')`, 40, 50)

// SB-6: the recording entry appears with the recording class when recording starts, disappears when stopped
await page.evaluate(`(() => { const tools = ng.getComponent(document.querySelector('session-tools-compose-bar')).tools; tools.startCommandRecording(tools.getFocusedTerminalTab()); return true })()`)
await sleep(1200)
const recOn = await itemState(`i => /录制|Rec/.test(i.textContent)`)
expect('SB-6: command-recording entry appears in red while recording', recOn, s => !!s && /recording/.test(s.cls))
await page.evaluate(`(() => { const tools = ng.getComponent(document.querySelector('session-tools-compose-bar')).tools; tools.discardCommandRecording(tools.getFocusedTerminalTab()); return true })()`)
await sleep(1200)
const recOff = await itemState(`i => /录制|Rec/.test(i.textContent)`)
expect('SB-7: command-recording entry disappears after the recording is discarded', recOff, null)

await page.shot(`${shotDir}/statusbar-regression.png`)
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
