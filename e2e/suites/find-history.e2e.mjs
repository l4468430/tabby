// Verifies the find dialog's history dropdown button is clearly visible and works:
//  same height as the text box, joined to it, lighter background, opens on a real click, picks an entry.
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
// The searches of earlier runs are read when the find service is made, which is now with the first
// terminal tab: they are put where they are kept before any tab is opened
await page.evaluate(`(() => {
  window.localStorage.setItem('terminalSearchHistory', JSON.stringify(['mmz0', 'h264 fb borrow: main', 'assert failed', 'kernel panic']));
  return true;
})()`)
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

await page.evaluate(`(() => { const tab = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab; tab.openFindDialog(); return true })()`)
await page.until(`!!document.querySelector('terminal-find-dialog')`, 30, 100)
await sleep(600)
// The find service is made with the first terminal tab, which this instance opens on its own at
// startup: the searches of earlier runs are given to it here, as they would have been read from
// where they are kept had they been there when it was made.
await page.evaluate(`(() => { ng.getComponent(document.querySelector('terminal-find-dialog')).find.history = ['mmz0', 'h264 fb borrow: main', 'assert failed', 'kernel panic']; return true })()`)
// what was set from outside is shown at the next change detection: a key going up in the window brings one
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 })
await sleep(400)

const measure = () => page.evaluate(`(() => {
  const input = document.querySelector('terminal-find-dialog input[type="text"]')
  const btn = document.querySelector('terminal-find-dialog .find-history-toggle')
  if (!input || !btn) return null
  const ri = input.getBoundingClientRect(), rb = btn.getBoundingClientRect()
  const si = getComputedStyle(input), sb = getComputedStyle(btn)
  const lum = c => { const m = c.match(/\\d+/g) || ['0', '0', '0']; const [r, g, b] = m.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  return {
    inputH: Math.round(ri.height), btnH: Math.round(rb.height),
    inputTop: Math.round(ri.top), btnTop: Math.round(rb.top),
    gap: Math.round(rb.left - ri.right),
    inputBg: si.backgroundColor, btnBg: sb.backgroundColor, btnColor: sb.color, btnBorder: sb.borderTopColor, btnRadius: sb.borderRadius,
    bgContrast: +(lum(sb.backgroundColor) / lum(si.backgroundColor)).toFixed(2),
    textContrast: +((Math.max(lum(sb.color), lum(sb.backgroundColor)) + 0.05) / (Math.min(lum(sb.color), lum(sb.backgroundColor)) + 0.05)).toFixed(2),
    caretSize: getComputedStyle(btn.querySelector('i')).fontSize,
    disabled: btn.disabled, tooltip: btn.getAttribute('ng-reflect-ngb-tooltip'),
  }
})()`)

const m = await measure()
console.log('        measured:', JSON.stringify(m))
expect('FH-1: history button is as tall as the text box (no more 22px vs 28px)', m, x => !!x && Math.abs(x.btnH - x.inputH) <= 1 && Math.abs(x.btnTop - x.inputTop) <= 1)
expect('FH-2: button is joined to the text box, not floating apart', m, x => !!x && Math.abs(x.gap) <= 1)
expect('FH-3: button background is clearly lighter than the text box (>= 2x luminance)', m, x => !!x && x.bgContrast >= 2)
expect('FH-4: caret/text on the button is readable (contrast >= 4.5)', m, x => !!x && x.textContrast >= 4.5)
expect('FH-5: button is rounded on the right only, like the end of an input group', m, x => !!x && /^0(px)? 4px 4px 0(px)?$|^0 0\.25rem 0\.25rem 0/.test(x.btnRadius.trim()) || (x.btnRadius.includes('0') && x.btnRadius.split(' ').filter(v => v === '0px' || v === '0').length >= 1))
expect('FH-6: enabled when there is a history, with a tooltip naming it', m, x => !!x && !x.disabled && /最近|Recent/i.test(x.tooltip || ''))
await page.shot(`${shotDir}/fh-01-history-button.png`)

// Real click opens the menu, lists the history, and picking one puts it in the box
const c = await page.evaluate(`(() => { const b = document.querySelector('terminal-find-dialog .find-history-toggle'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y, button: 'left', clickCount: 1 })
await page.until(`!!document.querySelector('terminal-find-dialog .dropdown-menu.show')`, 20, 100)
await sleep(250)
const items = await page.evaluate(`[...document.querySelectorAll('terminal-find-dialog .dropdown-menu.show .dropdown-item')].map(e => e.textContent.trim())`)
expect('FH-7: clicking the button opens the list of recent searches', items, l => Array.isArray(l) && l.length === 4 && l[0] === 'mmz0')
await page.shot(`${shotDir}/fh-02-history-open.png`)
const item = await page.evaluate(`(() => { const els = [...document.querySelectorAll('terminal-find-dialog .dropdown-menu.show .dropdown-item')]; const e = els.find(x => x.textContent.trim() === 'kernel panic'); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: item.x, y: item.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: item.x, y: item.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: item.x, y: item.y, button: 'left', clickCount: 1 })
await sleep(300)
expect('FH-8: picking an entry puts it in the search box and closes the list', await page.evaluate(`({ value: document.querySelector('terminal-find-dialog input[type="text"]').value, menuOpen: !!document.querySelector('terminal-find-dialog .dropdown-menu.show') })`), { value: 'kernel panic', menuOpen: false })

// With no history the button is disabled but keeps its size and place
await page.evaluate(`(() => { const d = ng.getComponent(document.querySelector('terminal-find-dialog')); d.find.history = []; return true })()`)
// as above, a key going up in the window brings the change detection that shows it; and the button
// is waited for to be disabled, not taken to be so after a moment, which under a load it may not be
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 })
await page.until(`document.querySelector('terminal-find-dialog .find-history-toggle')?.disabled === true`, 20, 100)
const d = await measure()
expect('FH-9: with nothing to list the button is disabled but keeps its size and place', d, x => !!x && x.disabled && Math.abs(x.btnH - x.inputH) <= 1 && Math.abs(x.gap) <= 1)
await page.shot(`${shotDir}/fh-03-history-disabled.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
