// Regression: every other SelectorService popup (no actions) must look and work exactly as before.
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

async function mouseClick (selectorExpr) {
  const rect = await page.evaluate(`(() => {
    const el = ${selectorExpr};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`)
  if (!rect || rect.w === 0 || rect.h === 0) throw new Error(`not visible: ${selectorExpr} -> ${JSON.stringify(rect)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await sleep(180)
}

async function focusTerminal () {
  // Wait until xterm's helper textarea really owns the focus again (modal close animation)
  await page.until(`(() => { const t = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab; return document.activeElement === t.frontend.xterm.textarea; })()`, 40, 100)
}

const popupInfo = `(() => {
  const m = document.querySelector('selector-modal');
  if (!m) return null;
  const input = m.querySelector('input');
  const r = input.getBoundingClientRect();
  return {
    placeholder: input.placeholder,
    focused: document.activeElement === input,
    actionButtons: m.querySelectorAll('.selector-action-btn').length,
    items: [...m.querySelectorAll('.list-group-item')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
    inputLeft: Math.round(r.left), inputWidth: Math.round(r.width),
  };
})()`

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
await page.until(`!!document.querySelector('session-tools-compose-bar')`, 50, 300)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(800)

const openTools = `(() => { const bar = document.querySelector('session-tools-quick-command-bar') || document.querySelector('session-tools-compose-bar'); return ng.getComponent(bar).tools; })()`

// 1. Encoding picker (opened from the status bar "UTF-8" item) — real mouse click
await mouseClick(`[...document.querySelectorAll('status-bar .status-bar-item')].find(i => i.textContent.trim() === 'UTF-8')`)
await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
await sleep(250)
const enc = await page.evaluate(`(() => ${popupInfo})()`)
expect('SEL-1: Encoding picker opens, autofocuses its input, and has NO action buttons', enc, p =>
  !!p && /编码|encoding/i.test(p.placeholder) && p.focused && p.actionButtons === 0 && p.items.length > 1)
await page.shot(`${shotDir}/06-selector-encoding.png`)

// 2. Type to filter, then press Escape: must close and change nothing
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'G', text: 'G' })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'G' })
await sleep(250)
const filtered = await page.evaluate(`(() => ${popupInfo})()`)
expect('SEL-2: Typing filters the list', filtered, p => p.items.length >= 1 && p.items.length < enc.items.length)
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await page.until(`!document.querySelector('selector-modal')`, 20, 150)
const encAfter = await page.evaluate(`(() => ${openTools})().encodingFor(ng.getComponent(document.querySelector('session-tools-compose-bar')).tab)`)
expect('SEL-3: Escape closes the picker without changing the encoding', encAfter, 'utf-8')

await mouseClick(`document.querySelector('.xterm-screen')`)
await sleep(250)
// 3. Command history picker — open it via the service, pick the 2nd entry with the real keyboard
for (const ch of 'echo SEL_REG_A') {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
  await sleep(20)
}
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await sleep(600)
for (const ch of 'echo SEL_REG_B') {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
  await sleep(20)
}
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await sleep(700)

await page.evaluate(`(() => { ${openTools}.showCommandHistory(); return true; })()`)
await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
await sleep(250)
const hist = await page.evaluate(`(() => ${popupInfo})()`)
expect('SEL-4: Command history picker lists the typed commands with no action buttons', hist, p =>
  !!p && /历史|history/i.test(p.placeholder) && p.actionButtons === 0 && p.items.some(i => i.includes('echo SEL_REG_B')))
await page.shot(`${shotDir}/07-selector-history.png`)

// ArrowDown moves the highlight, Enter runs the highlighted one
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
await sleep(200)
const highlighted = await page.evaluate(`(() => { const a = document.querySelector('selector-modal .list-group-item.active'); return a ? a.textContent.replace(/\\s+/g, ' ').trim() : ''; })()`)
expect('SEL-5: ArrowDown highlights the 2nd history entry (SEL_REG_A)', highlighted, h => h.includes('echo SEL_REG_A'))
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await page.until(`!document.querySelector('selector-modal')`, 20, 150)
await sleep(1200)
const ran = await page.evaluate(`(() => {
  const tab = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab;
  const buf = tab.frontend.xterm.buffer.active;
  let all = '';
  for (let i = Math.max(0, buf.length - 60); i < buf.length; i++) all += (buf.getLine(i)?.translateToString(true) || '') + '\\n';
  const hits = all.split('\\n').filter(l => l.includes('echo SEL_REG_A'));
  return hits.length;
})()`)
expect('SEL-6: Enter runs the highlighted command in the terminal (it appears a 2nd time on screen)', ran, n => n >= 2)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
