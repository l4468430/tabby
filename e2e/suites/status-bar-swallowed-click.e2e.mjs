// A click held across a redraw of the status bar must still open what it was pressed on: the mouse is
// pressed on "UTF-8", the status bar redraws its entries meanwhile (about every 500 ms, as the
// connected time ticks), and the button is let go.
import { connect, sleep } from '../cdp-lib.mjs'

const [port] = process.argv.slice(2)
const page = await connect(port)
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

const rect = await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(i => i.textContent.trim() === 'UTF-8');
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`)

let lost = 0
let opened = 0
const trials = 14
for (let i = 0; i < trials; i++) {
  await page.evaluate(`(() => { window.__clicks = 0; document.querySelector('status-bar .status-bar').addEventListener('click', () => { window.__clicks++ }, { once: true, capture: true }); return true })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
  await sleep(40)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  // Hold the button across a status-bar refresh (they happen about every 500 ms)
  await sleep(650)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await sleep(250)
  const state = await page.evaluate(`({ modal: !!document.querySelector('selector-modal'), clicks: window.__clicks })`)
  if (state.modal) {
    opened++
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await page.until(`!document.querySelector('selector-modal')`, 40, 50)
  } else {
    lost++
    console.log(`        trial ${i + 1}: the click was swallowed (click events fired: ${state.clicks})`)
  }
  await sleep(300)
}
const passed = lost === 0
console.log(`${passed ? 'PASS' : 'FAIL'}  SBCLICK-1: a click held across a redraw of the status bar still opens the picker, ${trials} times over`)
if (!passed || process.env.VERBOSE) console.log(`        opened: ${opened}/${trials}, swallowed: ${lost}/${trials}`)
page.close()
console.log(`\ndone: ${passed ? 0 : 1} failed`)
process.exitCode = passed ? 0 : 1
