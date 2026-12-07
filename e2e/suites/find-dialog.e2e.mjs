// Full real-mouse & real-keystroke E2E for the find dialog fixes:
//  drag, find-next under output (modal AND non-modal), non-modal typing while dialog stays open,
//  position persisted across reopen, modal focus trap still works, close button still closes.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const ESC = String.fromCharCode(27), CR = String.fromCharCode(13), LF = String.fromCharCode(10)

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

// Ten needles among filler, so there is always another one to go to
await page.evaluate(`(() => {
  const tab = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab
  const E = ${JSON.stringify(ESC)}, CR = ${JSON.stringify(CR)}, LF = ${JSON.stringify(LF)}
  let s = ''
  let n = 0
  for (let k = 0; k < 10; k++) {
    for (let i = 0; i < 40; i++) s += 'filler ' + k + '-' + i + CR + LF
    s += 'NEEDLE number ' + (++n) + ' end' + CR + LF
  }
  tab.session.emitOutput(Buffer.from(s, 'utf8'))
  return true
})()`)
await sleep(800)

const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
// The dialog slides in when it opens: wait until it is there and has come to rest (its place no
// longer changes between frames), rather than a fixed pause that a slow cold boot can outrun
const openFind = async () => {
  await page.evaluate(`(() => { ${TAB}.openFindDialog(); return true })()`)
  await page.until(`!!document.querySelector('terminal-find-dialog')`, 40, 100)
  let last = null
  for (let i = 0; i < 30; i++) {
    const now = await dlgRect()
    if (now && last && now.left === last.left && now.top === last.top && now.w === last.w) break
    last = now
    await sleep(100)
  }
  await sleep(150)
}
// Waits until the dialog is gone for good (the slide-out animation takes a moment)
const waitClosed = () => page.until(`!document.querySelector('terminal-find-dialog')`, 40, 100)
const dlgRect = () => page.evaluate(`(() => { const d = document.querySelector('terminal-find-dialog'); if (!d) return null; const r = d.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } })()`)
const viewport = () => page.evaluate(`(() => {
  const t = ${TAB}
  const b = t.frontend.xterm.buffer.active
  const sel = t.frontend.xterm.getSelectionPosition()
  return { viewportY: b.viewportY, rows: t.frontend.xterm.rows, selY: sel ? sel.start.y : null, selLine: sel ? (b.getLine(sel.start.y)?.translateToString(true) || '') : '' }
})()`)
const inView = v => v.selY !== null && v.selY >= v.viewportY && v.selY < v.viewportY + v.rows
const typeInto = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(12)
  }
}
const enter = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: CR })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(220)
}
const escape = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  // the dialog only has to be gone once the next step looks; an escape that is not meant to close
  // it (none in this test) would simply time out here and be reported by the next assertion
  await waitClosed()
  await sleep(120)
}
const drag = async (fromExpr, dx, dy, steps = 6) => {
  const r = await page.evaluate(`(() => { const el = ${fromExpr}; const b = el.getBoundingClientRect(); return { x: b.left + b.width * 0.4, y: b.top + b.height / 2 } })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  for (let i = 1; i <= steps; i++) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + dx * i / steps, y: r.y + dy * i / steps, buttons: 1 })
    await sleep(30)
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x + dx, y: r.y + dy, button: 'left', clickCount: 1 })
  await sleep(250)
}
const setModal = on => page.evaluate(`(() => { ng.getComponent(document.querySelector('app-root')).config.store.terminal.searchOptions.modal = ${on}; return true })()`)
const flood = on => on
  ? page.evaluate(`(() => {
      const session = ${TAB}.session
      let n = 0
      const CR = ${JSON.stringify(CR)}, LF = ${JSON.stringify(LF)}
      window.__flood = setInterval(() => { if (!session.open) return; let c = ''; for (let i = 0; i < 4; i++) c += 'live log ' + (++n) + CR + LF; session.emitOutput(Buffer.from(c, 'utf8')) }, 100)
      return true
    })()`)
  : page.evaluate(`clearInterval(window.__flood)`)

// ------------------------------------------------------------------ (a) drag
await openFind()
const home = await dlgRect()
const winSize = await page.evaluate(`({ w: window.innerWidth, h: window.innerHeight })`)
expect('FD-1: dialog opens at its default place (top right, 16px from the right edge)', home, r => !!r && Math.abs((winSize.w - 16 - r.w) - r.left) <= 2 && r.top < 60)
await drag(`document.querySelector('terminal-find-dialog .find-dialog-header')`, -420, 300)
const moved = await dlgRect()
expect('FD-2: dragging the title bar moves the dialog by the pointer distance', { dx: moved.left - home.left, dy: moved.top - home.top }, d => Math.abs(d.dx + 420) <= 2 && Math.abs(d.dy - 300) <= 2)
expect('FD-3: dialog still open and input focused after a drag', await page.evaluate(`(() => ({ open: !!document.querySelector('terminal-find-dialog'), focused: document.activeElement === document.querySelector('terminal-find-dialog input[type="text"]') }))()`), { open: true, focused: true })
// clamped inside the window when thrown off-screen
await drag(`document.querySelector('terminal-find-dialog .find-dialog-header')`, -5000, -5000)
const clamped = await dlgRect()
const win = await page.evaluate(`({ w: window.innerWidth, h: window.innerHeight })`)
expect('FD-4: a drag off-screen is clamped so the title bar stays reachable', clamped, r => r.top >= 8 && r.left + r.w >= 72 && r.top <= win.h)
await page.shot(`${shotDir}/fd-01-dragged.png`)
await escape()

// persisted across reopen
await openFind()
const reopened = await dlgRect()
expect('FD-5: the dragged place is remembered when the dialog is reopened', reopened, r => r.left === clamped.left && r.top === clamped.top)
await escape()

// ------------------------------------------------- (b) find next under output
await setModal(true)
// Go round, so that "Find next" can be pressed more times than there are matches: what is under
// test is that the match is on screen while output keeps coming in
await page.evaluate(`(() => { ng.getComponent(document.querySelector('app-root')).config.store.terminal.searchOptions.wrapAround = true; return true })()`)
await page.evaluate(`window.localStorage.removeItem('terminalFindDialogPosition')`)
await openFind()
await flood(true)
await sleep(500)
await page.evaluate(`(() => { const i = document.querySelector('terminal-find-dialog input[type="text"]'); i.focus(); i.select(); return true })()`)
await typeInto('NEEDLE')
await enter()
let allInView = true
const seen = []
for (let i = 0; i < 6; i++) {
  await enter()
  await sleep(180)
  const v = await viewport()
  seen.push(`${v.selY}@${v.viewportY}`)
  if (!inView(v) || !/NEEDLE/.test(v.selLine)) allInView = false
}
expect('FD-6: modal + output flowing: every "Find next" lands on a NEEDLE that is in view', { allInView, seen: seen.join(' ') }, r => r.allInView)
await page.shot(`${shotDir}/fd-02-flood-modal.png`)

// Shift+Enter goes the other way, still in view under output
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: CR })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 })
await sleep(250)
const upV = await viewport()
expect('FD-7: Shift+Enter under output goes to the previous match, in view', upV, v => inView(v) && /NEEDLE/.test(v.selLine))

// The "Find next" button too
const btn = await page.evaluate(`(() => { const b = [...document.querySelectorAll('terminal-find-dialog button')].find(x => /查找下一个|Find next/.test(x.textContent)); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn.x, y: btn.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 })
await sleep(250)
expect('FD-8: the "Find next" button under output lands in view too', await viewport(), v => inView(v) && /NEEDLE/.test(v.selLine))
await flood(false)
await escape()

// ------------------------------------------- (c) non-modal: terminal stays usable
await setModal(false)
await openFind()
await page.evaluate(`(() => { const i = document.querySelector('terminal-find-dialog input[type="text"]'); i.focus(); i.select(); return true })()`)
await typeInto('NEEDLE')
await enter()
await sleep(300)
expect('FD-9: non-modal: no backdrop is shown', await page.evaluate(`!!document.querySelector('.find-dialog-backdrop')`), false)

// Clicking the terminal puts the view back at the bottom, where the prompt is, as clicking a
// terminal that was scrolled back to a match does for a user too
const term = await page.evaluate(`(() => { const r = document.querySelector('.xterm-screen').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height - 30 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: term.x, y: term.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: term.x, y: term.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: term.x, y: term.y, button: 'left', clickCount: 1 })
await sleep(300)
await page.evaluate(`(() => { ${TAB}.frontend.scrollToBottom(); return true })()`)
await sleep(200)
const afterClick = await page.evaluate(`(() => ({ dialogShown: (() => { const d = document.querySelector('terminal-find-dialog'); return !!d && !d.classList.contains('d-none') })(), termFocused: document.activeElement === ${TAB}.frontend.xterm.textarea }))()`)
expect('FD-10: non-modal: clicking the terminal focuses it and the dialog stays open', afterClick, { dialogShown: true, termFocused: true })

// type into the terminal while the dialog is open
await typeInto('echo WHILE_FIND_OPEN')
await enter()
await sleep(500)
// Judge by what is on screen: the command's echo and its output both visible in the rows in view.
// (Reading around the cursor is not reliable in this test: the bulk-feeding of filler above leaves
// the cursor row out of step with the view; a real device streams its output in small chunks.)
const typed = await page.evaluate(`(() => { const t = ${TAB}; const b = t.frontend.xterm.buffer.active; let s = ''; for (let i = b.viewportY; i < Math.min(b.viewportY + t.frontend.xterm.rows, b.length); i++) s += (b.getLine(i)?.translateToString(true) || '') + String.fromCharCode(10); return { onScreen: /WHILE_FIND_OPEN[\\s\\S]*WHILE_FIND_OPEN/.test(s), dialogShown: (() => { const d = document.querySelector('terminal-find-dialog'); return !!d && !d.classList.contains('d-none') })() } })()`)
expect('FD-11: non-modal: a command typed in the terminal runs while the dialog stays open', typed, { onScreen: true, dialogShown: true })

// back to the box with Ctrl+F, search under output again in non-modal mode
await flood(true)
await sleep(300)
await page.evaluate(`(() => { ${TAB}.openFindDialog(); return true })()`)
await sleep(300)
expect('FD-12: non-modal: reopening puts the focus back in the search box', await page.evaluate(`document.activeElement === document.querySelector('terminal-find-dialog input[type="text"]')`), true)
let nmAll = true
for (let i = 0; i < 4; i++) {
  await enter()
  await sleep(180)
  const v = await viewport()
  if (!inView(v) || !/NEEDLE/.test(v.selLine)) nmAll = false
}
expect('FD-13: non-modal + output flowing: "Find next" lands in view every time', nmAll, true)
await page.shot(`${shotDir}/fd-03-nonmodal-flood.png`)
await flood(false)

// Escape in the box closes it
await escape()
expect('FD-14: Escape closes the non-modal dialog', await page.evaluate(`!!document.querySelector('terminal-find-dialog')`), false)

// ---------------------------------------------------- modal regression: trap
await setModal(true)
await openFind()
// try to click the terminal behind the backdrop
const term2 = await page.evaluate(`(() => { const r = document.querySelector('.xterm-screen').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height - 30 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: term2.x, y: term2.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: term2.x, y: term2.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: term2.x, y: term2.y, button: 'left', clickCount: 1 })
await sleep(300)
expect('FD-15: modal: a click behind the backdrop does not take the focus out of the dialog', await page.evaluate(`document.activeElement === document.querySelector('terminal-find-dialog input[type="text"]') || !!document.activeElement.closest('terminal-find-dialog')`), true)
// the close button still closes (drag must not have broken it)
const x = await page.evaluate(`(() => { const b = document.querySelector('terminal-find-dialog .find-dialog-close'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x.x, y: x.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x.x, y: x.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x.x, y: x.y, button: 'left', clickCount: 1 })
await waitClosed()
expect('FD-16: the close button closes the dialog without moving it', await page.evaluate(`!!document.querySelector('terminal-find-dialog')`), false)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
