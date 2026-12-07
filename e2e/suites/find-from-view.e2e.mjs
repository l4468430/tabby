// E2E: with nothing selected, a search starts from what is in view (not from the top of the buffer).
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
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  window.localStorage.removeItem('terminalFindDialogPosition');
  return true;
})()`)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(1500)

const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
// 500 filler lines with a needle every 50 => needles on rows ~50, 100, ..., 500
await page.evaluate(`(() => {
  const tab = ${TAB}
  let s = '', n = 0
  for (let k = 0; k < 10; k++) { for (let i = 0; i < 50; i++) s += 'filler ' + k + '-' + i + ${JSON.stringify(CR)} + ${JSON.stringify(LF)}; s += 'NEEDLE number ' + (++n) + ' end' + ${JSON.stringify(CR)} + ${JSON.stringify(LF)} }
  tab.session.emitOutput(Buffer.from(s, 'utf8'))
  return true
})()`)
await sleep(900)

const state = () => page.evaluate(`(() => {
  const t = ${TAB}
  const b = t.frontend.xterm.buffer.active
  const sel = t.frontend.xterm.getSelectionPosition()
  return { viewportY: b.viewportY, rows: t.frontend.xterm.rows, length: b.length, selY: sel ? sel.start.y : null, selLine: sel ? (b.getLine(sel.start.y)?.translateToString(true) || '').trim() : '' }
})()`)
const needleNo = line => { const m = /NEEDLE number (\d+)/.exec(line || ''); return m ? Number(m[1]) : null }
const scrollTo = async row => {
  await page.evaluate(`(() => { const t = ${TAB}; t.frontend.xterm.clearSelection(); t.frontend.xterm.scrollToLine(${row}); return true })()`)
  await sleep(400)
}
const openFind = async () => {
  await page.evaluate(`(() => { ${TAB}.openFindDialog(); return true })()`)
  await page.until(`!!document.querySelector('terminal-find-dialog')`, 40, 100)
  await sleep(700)
  await page.evaluate(`(() => { const i = document.querySelector('terminal-find-dialog input[type="text"]'); i.focus(); i.select(); return true })()`)
  for (const ch of 'NEEDLE') { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }) }
}
const enter = async (shift = false) => {
  const mods = shift ? 8 : 0
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: mods, text: CR })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: mods })
  await sleep(300)
}

// Picks "down"/"up" the way a user does: a real click on the radio of that name in the dialog
const pickDirection = async way => {
  const r = await page.evaluate(`(() => {
    const labels = [...document.querySelectorAll('terminal-find-dialog fieldset legend')]
    const group = labels.find(l => /方向|Direction/.test(l.textContent)).parentElement
    const radios = [...group.querySelectorAll('input[type="radio"]')]
    const el = radios[${way === 'up' ? 1 : 0}]
    const b = el.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(250)
  await page.evaluate(`(() => { const i = document.querySelector('terminal-find-dialog input[type="text"]'); i.focus(); return true })()`)
}
const escape = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.until(`!document.querySelector('terminal-find-dialog')`, 40, 100)
  await sleep(150)
}

await openFind()

// SV-1: view scrolled back to the middle; down lands on the first needle at/after the view's top
await scrollTo(260)
let v = await state()
await enter()
let s = await state()
expect('SV-1: view in the middle (top row 260), Find next lands on the first needle at/after the view, in view', { sel: s.selY, view: s.viewportY, top: v.viewportY, n: needleNo(s.selLine) }, r =>
  r.sel >= r.top && r.sel < r.view + s.rows && r.n === 6)

// SV-2: going on from there steps through the needles in order, as before
await enter()
s = await state()
expect('SV-2: the next Find next goes on to the following needle', s, x => needleNo(x.selLine) === 7)

// SV-3: Shift+Enter goes back to the previous one
await enter(true)
s = await state()
expect('SV-3: Shift+Enter goes back to the previous needle', s, x => needleNo(x.selLine) === 6)

// SV-4: with direction = up and nothing selected, the search starts from the BOTTOM row in view
await scrollTo(260)
await pickDirection('up')
v = await state()
await enter()
s = await state()
expect('SV-4: view in the middle (bottom row ~286), direction up: lands on the last needle at/above the view bottom', { sel: s.selY, view: v.viewportY, bottom: v.viewportY + v.rows - 1, n: needleNo(s.selLine) }, r =>
  r.n === 5 && r.sel <= r.bottom)

const setWrap = async on => {
  await page.evaluate(`(() => { ng.getComponent(document.querySelector('app-root')).config.store.terminal.searchOptions.wrapAround = ${on}; return true })()`)
  await sleep(150)
}

// SV-5: view at the very bottom (the live end): the last needle is inside that view, so it is
// landed on first, rather than one from the top of the buffer
await setWrap(false)
await pickDirection('down')
await scrollTo(100000)
v = await state()
await enter()
s = await state()
expect('SV-5: view at the bottom, nothing selected: lands on the last needle, which is in view', { n: needleNo(s.selLine), top: v.viewportY, sel: s.selY, viewAtBottom: v.viewportY >= v.length - v.rows }, r =>
  r.n === 10 && r.sel >= r.top && r.viewAtBottom)

// SV-5b: with wrapAround=false, searching down past the last match does NOT jump to the top
await enter()
s = await state()
expect('SV-5b: with wrapAround=false, pressing Enter on the last match stays put (no jump to row 0)', s, x => needleNo(x.selLine) === 10)

// SV-5c: with wrapAround=true, pressing Enter wraps cleanly to the first needle
await setWrap(true)
await enter()
s = await state()
expect('SV-5c: with wrapAround=true, pressing Enter past the last wraps round to needle 1', s, x => needleNo(x.selLine) === 1)

// SV-6: after hitting the last match with wrapAround=false, scrolling back to row 0 and searching down works (no stale state lock)
await setWrap(false)
await scrollTo(100000)
await enter() // lands on 10
await enter() // hits noMore at 10
await scrollTo(0)
await enter()
s = await state()
expect('SV-6: scrolling to top after hitting noMore at bottom still finds needle 1', s, x => needleNo(x.selLine) === 1)

// SV-7: view at the top, direction up. The top view (rows 42..68) holds needle 1 on row ~55, so
// searching up from the view finds it, in view, without going round to the bottom.
await pickDirection('up')
await scrollTo(0)
await enter()
s = await state()
expect('SV-7a: view at top, up with wrapAround=false finds the needle in the top view (no jump to bottom)', { selY: s.selY, view: s.viewportY, n: needleNo(s.selLine) }, r => r.n === 1 && r.selY >= r.view && r.selY <= r.view + s.rows)
await setWrap(true)
await scrollTo(0)
await enter()
s = await state()
expect('SV-7b: standing on the first needle, up with wrapAround=true wraps round to needle 10', s, x => needleNo(x.selLine) === 10)
await setWrap(false)

// SV-8: a selection made by hand inside the viewport is where the search goes on from
await pickDirection('down')
await page.evaluate(`(() => { const t = ${TAB}; const row = 125; t.frontend.xterm.scrollToLine(row); t.frontend.xterm.select(0, row, 3); return true })()`)
await sleep(400)
v = await state()
await enter()
s = await state()
expect('SV-8: with a visible selection of the user\'s own, the search goes on from it', { sel: s.selY, from: 125, n: needleNo(s.selLine) }, r => r.n === 3 && r.sel > r.from)

// SV-9: a needle inside the view is found first, rather than one after the view
await scrollTo(296)
v = await state()
await enter()
s = await state()
expect('SV-9: a needle inside the view is landed on first', { n: needleNo(s.selLine), top: v.viewportY, bottom: v.viewportY + v.rows - 1, sel: s.selY }, r => r.n === 6 && r.sel >= r.top && r.sel <= r.bottom)

// SV-10: a match the search landed on stays the place it goes on from, even once the view has been
// scrolled away from it. It is the match the user was last taken to, and it is what a search goes
// on from, as in every editor; only with NOTHING selected does the view decide where to start.
await setWrap(true)
await scrollTo(0)
await enter() // with nothing selected: the first needle in the top view
const atOne = await state()
await page.evaluate(`(() => { ${TAB}.frontend.xterm.scrollToLine(320); return true })()`)
await sleep(300)
await enter()
s = await state()
expect('SV-10: with a match selected, the search goes on from it even when the view was scrolled away', { oldRow: atOne.selY, newRow: s.selY, oldN: needleNo(atOne.selLine), n: needleNo(s.selLine) }, r =>
  r.oldN === 1 && r.n === 2 && r.newRow > r.oldRow)

// SV-11: ...and once that selection is cleared, the view takes over again
await scrollTo(320)
v = await state()
await enter()
s = await state()
expect('SV-11: with the selection cleared, the search starts from the view again', { sel: s.selY, top: v.viewportY, n: needleNo(s.selLine) }, r => r.n === 7 && r.sel >= r.top)
await page.shot(`${shotDir}/sv-01-from-view.png`)

await escape()
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
