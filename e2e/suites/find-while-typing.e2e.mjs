// The find dialog of the terminal as the text is typed, F3 / Shift+F3, a match across a wrapped
// line, and the whole-word option. Real mouse and keyboard in an isolated instance.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const CR = String.fromCharCode(13)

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
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(22)
  }
}
const key = async (k, code, vk, modifiers = 0, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(320)
}
const F3 = (shift = false) => key('F3', 'F3', 114, shift ? 8 : 0)
const click = async (expr, wait = 300) => {
  const r = await page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
}
/** A real click near the bottom left of the terminal, where the floating dialog does not cover it */
const clickTerminalCorner = async () => {
  const r = await page.evaluate(`(() => { const b = document.querySelector('.xterm-screen').getBoundingClientRect(); return { x: b.left + 30, y: b.bottom - 30 } })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(350)
}
const focusBox = () => page.evaluate(`(() => { const i = document.querySelector('terminal-find-dialog input[type="text"]'); i.focus(); i.select(); return true })()`)
const scrollTo = row => page.evaluate(`(() => { ${TAB}.frontend.xterm.scrollToLine(${row}); return true })()`)
// what is selected, what the counter says, what is painted on the rows in view, and where the focus is
const look = (word = 'alpha') => page.evaluate(`(() => {
  const t = ${TAB}; const x = t.frontend.xterm; const b = x.buffer.active
  const sel = x.getSelectionPosition()
  const counter = document.querySelector('terminal-find-dialog .result-counter')
  let inView = 0
  for (let r = b.viewportY; r < Math.min(b.viewportY + x.rows, b.length); r++) if ((b.getLine(r)?.translateToString(true) || '').includes(${JSON.stringify(word)})) inView++
  return {
    line: sel ? (b.getLine(sel.start.y)?.translateToString(true) || '').trim() : null,
    selX: sel ? sel.start.x : null,
    selY: sel ? sel.start.y : null,
    counter: counter ? counter.textContent.trim() : '',
    counterIsError: !!counter && counter.classList.contains('text-danger'),
    found: document.querySelectorAll('.xterm-find-result-decoration').length,
    active: document.querySelectorAll('.xterm-find-active-result-decoration').length,
    inView,
    inputFocused: document.activeElement === document.querySelector('terminal-find-dialog input[type="text"]'),
    xtermFocused: document.activeElement === x.textarea,
    dialog: !!document.querySelector('terminal-find-dialog') && !document.querySelector('terminal-find-dialog').classList.contains('d-none'),
  }
})()`)
const setOption = async (name, value) => {
  await page.evaluate(`(() => { ng.getComponent(document.querySelector('app-root')).config.store.terminal.searchOptions.${name} = ${JSON.stringify(value)}; return true })()`)
  await sleep(150)
}
const openDialog = async () => {
  await page.evaluate(`(() => { ${TAB}.openFindDialog(); return true })()`)
  await page.until(`(() => { const d = document.querySelector('terminal-find-dialog'); return !!(d && !d.classList.contains('d-none')) })()`, 30, 100)
  await sleep(500)
}

// The buffer: twelve lines with "alpha", one with the word cat in three words, and one line too
// long for the terminal, with a word where it wraps
const cols = await page.evaluate(`(() => {
  const t = ${TAB}; const cols = t.frontend.xterm.cols; let s = ''
  for (let i = 0; i < 120; i++) {
    if (i === 60) s += 'x'.repeat(cols - 3) + 'WRAPNEEDLE' + 'y'.repeat(40) + '\\r\\n'
    else if (i === 7) s += 'the cat sat: concat catalog\\r\\n'
    else if (i % 10 === 5) s += 'alpha line ' + i + '\\r\\n'
    else s += 'filler line ' + i + '\\r\\n'
  }
  t.session.emitOutput(Buffer.from(s, 'utf8')); return cols
})()`)
await sleep(900)
await setOption('modal', false)
await scrollTo(0)
await openDialog()
await focusBox()

// ------------------------------------------------------ as the text is typed
await typeText('alpha')
await sleep(450)
let s = await look()
expect('INC-1: typing shows the matches at once, without Enter: counted over the buffer, painted on the rows in view', s, v => v.counter === '12' && v.found === v.inView && v.inView > 0)
expect('INC-2: nothing is gone to yet: no match is selected', s, v => v.line === null && v.active === 0)
expect('INC-3: the typing stays in the text box', s, v => v.inputFocused === true)
await page.shot(`${shotDir}/m2-01-as-typed.png`)

await key('Backspace', 'Backspace', 8)
await key('Backspace', 'Backspace', 8)
await sleep(450)
s = await look()
expect('INC-4: typing on keeps what is still found: "alp" is in the same twelve lines', s, v => v.found === v.inView && v.counter === '12')

await typeText('zz')
await sleep(450)
s = await look()
expect('INC-5: a text that is not there says so, instead of nothing', s, v => v.found === 0 && v.counter === '无匹配' && !v.counterIsError)

// a pattern that does not compile
await focusBox()
await key('Backspace', 'Backspace', 8)
await setOption('regex', true)
await typeText('(')
await sleep(450)
s = await look()
expect('INC-6: a pattern that does not compile is said so as it is typed, in red', s, v => v.counterIsError && v.counter === '正则表达式无效')
await setOption('regex', false)

// clearing the text takes the matches away, and the focus stays in the box
await focusBox()
await key('Backspace', 'Backspace', 8)
await sleep(450)
s = await look()
expect('INC-7: clearing the text takes the matches and the count away, and keeps the focus in the box', s, v => v.found === 0 && v.counter === '' && v.inputFocused === true && !v.counterIsError)

// ------------------------------------------------------ F3 in the text box
await typeText('alpha')
await sleep(450)
await scrollTo(0)
await focusBox()
await F3()
let a = await look()
expect('F3-1: F3 in the text box goes to the first match in view', a, v => /alpha line 5$/.test(v.line || '') && v.counter === '1 / 12' && v.inputFocused)
await F3()
let b = await look()
expect('F3-2: F3 again goes to the next one: one step, and not two', b, v => /alpha line 15$/.test(v.line || '') && v.counter === '2 / 12')
await F3(true)
let c = await look()
expect('F3-3: Shift+F3 goes back one', c, v => /alpha line 5$/.test(v.line || '') && v.counter === '1 / 12')
await page.shot(`${shotDir}/m2-02-f3.png`)

// ------------------------------------------------------ F3 in the terminal
await clickTerminalCorner()
let where = await look()
expect('F3-0: the click landed in the terminal, which has the focus now, the dialog still open', where, v => v.xtermFocused && v.dialog)
await F3()
let d = await look()
expect('F3-4: F3 in the terminal goes to the next match from the view: one step, and not two', d, v => /alpha line 5$/.test(v.line || '') && v.counter === '1 / 12' && v.xtermFocused)
await F3()
d = await look()
expect('F3-5: and on to the one after, one step again', d, v => /alpha line 15$/.test(v.line || '') && v.counter === '2 / 12')
await F3(true)
let e = await look()
expect('F3-6: Shift+F3 in the terminal goes back one', e, v => /alpha line 5$/.test(v.line || '') && v.counter === '1 / 12')

// the dialog closed, the match it stood on still selected: F3 opens it and goes on from there
await page.evaluate(`(() => { ${TAB}.closeFindDialog(); ${TAB}.frontend.focus(); return true })()`)
await page.until(`(() => !document.querySelector('terminal-find-dialog'))()`, 30, 100)
await F3()
await page.until(`(() => { const d = document.querySelector('terminal-find-dialog'); return !!(d && !d.classList.contains('d-none')) })()`, 30, 100)
await sleep(700)
let f = await look()
expect('F3-7: with the dialog closed, F3 opens it and goes on from where the search stood', f, v => v.dialog && /alpha line 15$/.test(v.line || '') && v.counter === '2 / 12')

// ------------------------------------------------------ a match across a wrapped line
await focusBox()
await typeText('WRAPNEEDLE')
await sleep(500)
let w = await look('WRAPNEEDLE')
expect('WRAP-1: a word that the terminal wrapped from one row to the next is found, and counted, as the text is typed', w, v => v.counter === '1')
await key('Enter', 'Enter', 13, 0, CR)
await sleep(600)
w = await look('WRAPNEEDLE')
expect('WRAP-2: Enter goes to it, from wherever the search stood before: selected where it starts, marked as the match on both rows', w, v => v.counter === '1 / 1' && v.selX === cols - 3 && v.selY === 65 && v.active === 2)
await page.shot(`${shotDir}/m2-03-wrapped.png`)
// scrolled away and back, what is in view is painted again, on both rows
await scrollTo(100000)
await sleep(400)
await scrollTo(50)
await sleep(600)
w = await look('WRAPNEEDLE')
expect('WRAP-3: coming back to the line, the word is marked on both rows again', w, v => v.active === 2)

// ------------------------------------------------------ whole word
await scrollTo(0)
await focusBox()
await typeText('cat')
await sleep(500)
let ww = await look('cat')
expect('WW-1: "cat" is found three times on its line, in three words', ww, v => v.counter === '3')
// the line with the three is in view from the top: what is not the current match is painted yellow
await click(`[...document.querySelectorAll('terminal-find-dialog .form-check')].find(l => /整词|Whole word/.test(l.textContent)).querySelector('input')`, 600)
ww = await look('cat')
expect('WW-2: whole word on: only the word cat counts, and only it is painted', ww, v => v.counter === '1' && v.found === 1 && v.inView === 1)
expect('WW-3: and the option is kept', await page.evaluate(`ng.getComponent(document.querySelector('app-root')).config.store.terminal.searchOptions.wholeWord`), true)
await click(`[...document.querySelectorAll('terminal-find-dialog .form-check')].find(l => /整词|Whole word/.test(l.textContent)).querySelector('input')`, 600)
ww = await look('cat')
expect('WW-4: whole word off: all three again, all painted', ww, v => v.counter === '3' && v.found === 3 && v.inView === 1)

// ------------------------------------------------------ how long a look at the text takes
await page.evaluate(`(() => {
  const t = ${TAB}; let s = ''
  for (let i = 0; i < 2000; i++) s += 'line ' + i + ' of a log that keeps on going, with the letter e in every line\\r\\n'
  t.session.emitOutput(Buffer.from(s, 'utf8')); return true
})()`)
await sleep(3500)
const ms = await page.evaluate(`(() => {
  const f = ${TAB}.frontend; const out = {}
  for (const term of ['e', 'zz-not-there', 'line 1999']) {
    f.contentVersion++
    const t0 = performance.now(); f.highlightMatches(term, { regex: false, caseSensitive: false }); out[term] = Math.round(performance.now() - t0)
  }
  return out
})()`)
expect('TIME-1: a look at the text is quick, on a buffer of two thousand lines, for a letter in every line', ms, t => t.e < 400 && t['zz-not-there'] < 400 && t['line 1999'] < 400)
console.log(`        ms per look: ${JSON.stringify(ms)}`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
