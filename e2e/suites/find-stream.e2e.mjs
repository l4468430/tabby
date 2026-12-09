// A search on a stream with no line end in it, the same text over and over as a device prints it,
// found more times than are kept, while more of it keeps coming in. The whole app once stood still
// at that: the rows in view were read over for every row of them and the matches painted dozens of
// times over, thousands of pieces of the page made anew every time output came. The find dialog is
// opened with its hotkey and the text is typed for real; all the while the page has to keep answering.
//
// And what becomes of a search whose match leaves the buffer with its rows while output comes in.
// xterm keeps the selection where it was, with other text under it, and says nothing: the search
// went on from a place that was no match. It goes on from where its match is now.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const NAME = 'hcast_air_display_confirm'
/** What the stream is made of: the name with the mark of the one before it, so that the text looked for is in it over and over */
const UNIT = `_${NAME}`
const TERM = `${UNIT}_${NAME}`
const ONE = UNIT
const CR = String.fromCharCode(13)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

if (!await page.until(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`, 200, 300)) {
  console.log('the app did not come up in a minute')
  page.close()
  process.exit(3)
}
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  return true
})()`)
if (!await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.frontend?.xterm && tab.session?.open) })()`, 80, 250)) {
  throw new Error('the terminal session never opened')
}
await sleep(1500)

const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
const key = async (k, code, vk, modifiers = 0) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
}
const shiftEnter = () => key('Enter', 'Enter', 13, 8)
/** What the page's thread was busy with for longer than a frame, as the page sees it */
const watchLongTasks = () => page.evaluate(`(() => {
  window.__long = [];
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) window.__long.push(Math.round(e.duration)) }).observe({ entryTypes: ['longtask'] }) } catch { window.__noLongTasks = true }
  return true
})()`)
const longestTasks = () => page.evaluate(`JSON.stringify({ longest: window.__long.slice().sort((a, b) => b - a).slice(0, 6), count: window.__long.length })`)
const forgetTasks = () => page.evaluate(`(() => { window.__long.length = 0; return true })()`)
const noLongTask = tasks => {
  const t = JSON.parse(tasks)
  return t.count === 0 || Math.max(...t.longest) <= 150
}
/** More of the stream into the terminal, and a moment for it to be taken */
const moreStream = async (units = 600) => {
  await page.evaluate(`(() => { ${TAB}.session.emitOutput(Buffer.from(${JSON.stringify(UNIT.repeat(600))}.repeat(${Math.ceil(units / 600)}), 'utf8')); return true })()`)
  await sleep(500)
}
/** The stream coming in for a while, as from a port */
const startStream = async ms => {
  await page.evaluate(`(() => {
    const tab = ${TAB}; const piece = Buffer.from(${JSON.stringify(UNIT.repeat(300))}, 'utf8')
    window.__stream = { written: 0, on: true }
    const started = performance.now()
    const pump = () => {
      if (!window.__stream.on || performance.now() - started > ${ms}) { window.__stream.on = false; return }
      tab.session.emitOutput(piece); window.__stream.written++
      setTimeout(pump, 25)
    }
    pump(); return true
  })()`)
}
const streamState = () => page.evaluate(`JSON.stringify({ written: window.__stream.written, on: window.__stream.on })`)
// what is selected, what the counter says, and what is painted on the rows in view
const look = () => page.evaluate(`(() => {
  const t = ${TAB}; const x = t.frontend.xterm; const b = x.buffer.active
  const sel = x.getSelectionPosition()
  const counter = document.querySelector('terminal-find-dialog .result-counter')
  return {
    selected: sel ? x.getSelection() : null,
    // whether the row the selection starts on is in view
    selInView: !!sel && sel.start.y >= b.viewportY && sel.start.y < b.viewportY + x.rows,
    counter: counter ? counter.textContent.trim() : '',
    painted: document.querySelectorAll('.xterm-find-result-decoration').length,
    active: document.querySelectorAll('.xterm-find-active-result-decoration').length,
    rows: x.rows,
    bufferRows: b.length,
    dialog: !!document.querySelector('terminal-find-dialog') && !document.querySelector('terminal-find-dialog').classList.contains('d-none'),
    inputFocused: document.activeElement === document.querySelector('terminal-find-dialog input[type="text"]'),
  }
})()`)
const counterIs = async (pattern, tries = 60) => page.until(`(() => { const c = document.querySelector('terminal-find-dialog .result-counter'); return !!c && ${pattern}.test(c.textContent.trim()) })()`, tries, 100)

await watchLongTasks()
// what each landing of the search selects, read the moment it lands: output that comes in after may
// move rows out of the top of the buffer, and the selection with the match on them. The selection
// takes the row a match starts on; of a match that carries over to the next row, what is on that row.
await page.evaluate(`(() => { const f = ${TAB}.frontend; window.__landed = []; const select = f.selectMatch.bind(f); f.selectMatch = match => { select(match); window.__landed.push({ width: match.width, rows: match.parts ? match.parts.length : 1, text: f.xterm.getSelection() }) }; return true })()`)
/** Whether a landing is on the text looked for: all of it on one row, or its part on the row it starts on */
const onTheText = text => landing => text.startsWith(landing.text) && landing.text.length === landing.width && (landing.rows === 1 ? landing.text === text : landing.width < text.length)

// ------------------------------------------------------------ the stream, as long as the scrollback keeps and longer
const filled = await page.evaluate(`(async () => {
  const tab = ${TAB}; const x = tab.frontend.xterm; const keep = tab.config.store.terminal.scrollbackLines
  const piece = Buffer.from(${JSON.stringify(UNIT.repeat(1000))}, 'utf8')
  // as much as fills the scrollback, then four pieces more, so that rows are let go of at the top
  for (let i = 0; i < 400 && (i < 8 || x.buffer.active.length < keep + x.rows); i++) {
    tab.session.emitOutput(piece)
    await new Promise(r => setTimeout(r, 40))
  }
  for (let i = 0; i < 4; i++) {
    tab.session.emitOutput(piece)
    await new Promise(r => setTimeout(r, 40))
  }
  await new Promise(r => setTimeout(r, 1500))
  const b = x.buffer.active
  let wrapped = 0
  for (let r = 1; r < b.length; r++) if (b.getLine(r)?.isWrapped) wrapped++
  return JSON.stringify({ scrollback: keep, bufferRows: b.length, rowsWrappedFromTheOneBefore: wrapped })
})()`)
expect('FS-1: the terminal holds a stream with no line end, wrapped over the whole scrollback, full to its top', filled, f => {
  const s = JSON.parse(f)
  return s.bufferRows >= s.scrollback + 40 && s.rowsWrappedFromTheOneBefore >= s.bufferRows - 2
})

// ------------------------------------------------------------ the dialog, by its hotkey; the text, typed for real
await page.focusTerminal()
await key('F', 'KeyF', 70, 2 + 8)
await page.until(`(() => { const d = document.querySelector('terminal-find-dialog'); return !!(d && !d.classList.contains('d-none') && document.activeElement === d.querySelector('input[type="text"]')) })()`, 40, 100)
await page.type(TERM)
// the preview of the text comes a moment after the last character
const counted = await counterIs('/20000\\+/')
await sleep(600)
let v = await look()
expect('FS-2: the text typed for real is found more times than are kept, the counter says so', [counted, v.counter, v.inputFocused], ([found, counter, focused]) => found && /20000\+/.test(counter) && focused)
expect('FS-3: on the rows in view one piece of highlight a row is painted, not one a match', [v.painted, v.rows], ([painted, rows]) => painted >= rows - 1 && painted <= rows + 1)
expect('FS-4: and nothing is selected by the typing alone', [v.selected, v.active], ([selected, active]) => selected === null && active === 0)
expect('FS-5: no task of the page longer than a frame and a half came of typing and showing the text', await longestTasks(), noLongTask)
await forgetTasks()
await page.shot(`${shotDir}/find-stream-1-shown.png`)

// ------------------------------------------------------------ more of the stream keeps coming in
// A real key pressed while output comes in, and how long the page took to act on it
const answers = []
const ask = async () => {
  const t0 = Date.now()
  await page.evaluate(`1`, 20000)
  answers.push(Date.now() - t0)
}
const pressDuringOutput = async () => {
  const before = (await look()).counter
  const t0 = Date.now()
  await shiftEnter()
  const acted = await page.until(`(() => { const c = document.querySelector('terminal-find-dialog .result-counter'); return !!c && c.textContent.trim() !== ${JSON.stringify(before)} })()`, 60, 50)
  return { ms: Date.now() - t0, acted, counter: (await look()).counter }
}
await startStream(4000)
await sleep(150)
const pressed = []
for (let i = 0; i < 6; i++) {
  pressed.push(await pressDuringOutput())
  await ask()
  await ask()
  await sleep(450)
}
await page.until(`!window.__stream.on`, 60, 100)
const stream = await streamState()
v = await look()
expect('FS-6: six times Shift+Enter pressed for real while output kept coming in was each acted on at once', pressed.map(p => [p.acted, p.ms, p.counter]), list => list.every(([acted, ms]) => acted && ms <= 700))
expect('FS-7: and each landed on the text looked for, as it was the moment it landed', await page.evaluate(`window.__landed.slice(0, 6)`), list => list.length === 6 && list.every(onTheText(TERM)))
expect('FS-8: the page answered every asking while output kept coming in', answers.slice().sort((a, b) => b - a).slice(0, 4), worst => worst.length > 0 && Math.max(...worst) <= 500)
expect('FS-9: with no task of the page longer than a frame and a half', await longestTasks(), noLongTask)
expect('FS-10: the output was coming in all the while', stream, s => JSON.parse(s).on === false && JSON.parse(s).written >= 60)
// once the output has come to rest, a press lands on a match that stays where it is
await sleep(400)
await shiftEnter()
await sleep(500)
v = await look()
expect('FS-11: with the output at rest, Shift+Enter lands on a match that stays: the counter says which, and it is marked the current one', [v.counter, v.active, v.selInView, v.inputFocused, v.dialog], ([counter, active, inView, focused, dialog]) => /^\d+ \/ 20000\+$/.test(counter) && active === 1 && inView && focused && dialog)
expect('FS-12: still one piece of highlight a row on the rows in view', [v.painted, v.rows], ([painted, rows]) => painted >= rows - 1 && painted <= rows + 1)
await page.shot(`${shotDir}/find-stream-2-during-output.png`)
await forgetTasks()

// ------------------------------------------------------------ the match the search stands on leaves the buffer with its rows
// Another text, typed for real over the first, searched onwards from nothing selected
await page.evaluate(`(() => { ${TAB}.frontend.xterm.clearSelection(); return true })()`)
await key('A', 'KeyA', 65, 2)
await page.type(ONE)
await counterIs('/^20000\\+$/')
await page.enter()
await counterIs('/^1 \\/ 20000\\+$/')
expect('FS-13: another text typed for real, Enter lands on the first match there is', (await look()).counter, counter => /^1 \/ 20000\+$/.test(counter))
const landedBefore = await page.evaluate(`window.__landed.length`)
// rows leave the top of the buffer, the match the search stands on with them
await moreStream(1200)
await page.enter()
await counterIs('/^1 \\/ 20000\\+$/')
v = await look()
expect('FS-14: Enter, with that match gone with its rows, lands on the first match there is, the next one past all that went', [v.counter, await page.evaluate(`window.__landed.slice(${landedBefore})`)], ([counter, landed]) => /^1 \/ 20000\+$/.test(counter) && landed.length === 1 && landed.every(onTheText(ONE)))
// at the first match, backwards, with no going round: there is none before it
const stoodOn = (await look()).counter
await shiftEnter()
await sleep(400)
v = await look()
expect('FS-15: Shift+Enter at the first match, with no going round, stays on it', [v.counter, stoodOn, v.selected], ([counter, before, selected]) => counter === before && selected === ONE)
await moreStream(1200)
const landedAt = await page.evaluate(`window.__landed.length`)
await shiftEnter()
await sleep(500)
v = await look()
expect('FS-16: and Shift+Enter, with that match gone with its rows, starts from what is in view: the last match on or above the bottom row in view', [v.counter, v.selInView, v.active, await page.evaluate(`window.__landed.slice(${landedAt})`)], ([counter, inView, active, landed]) => /^\d+ \/ 20000\+$/.test(counter) && parseInt(counter, 10) > 1 && inView && active === 1 && landed.length === 1 && onTheText(ONE)(landed[0]))
await forgetTasks()

// ------------------------------------------------------------ the dialog closed, the highlights left, output still coming
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('terminal-find-dialog')`, 40, 100)
await sleep(300)
v = await look()
expect('FS-17: Escape closes the dialog for real, and the highlights stay, as they are set to', [v.dialog, v.painted, v.rows], ([dialog, painted, rows]) => !dialog && painted >= rows - 1 && painted <= rows + 1)
answers.length = 0
await startStream(1500)
for (let i = 0; i < 10; i++) {
  await ask()
  await sleep(80)
}
expect('FS-18: with the highlights shown and no dialog, the page keeps answering while output comes in', answers.slice().sort((a, b) => b - a).slice(0, 4), worst => worst.length > 0 && Math.max(...worst) <= 500)
expect('FS-19: and with no task longer than a frame and a half', await longestTasks(), noLongTask)
await page.until(`!window.__stream.on`, 40, 100)
await sleep(300)

// ------------------------------------------------------------ the terminal goes on taking what is typed
// The stream never ended the shell's line, so the shell is left out of this: what is typed for real has to reach the session
await page.evaluate(`(() => { window.__typed = []; const t = ${TAB}; const send = t.sendInput.bind(t); t.sendInput = (data, fromTerminal) => { window.__typed.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8')); return send(data, fromTerminal) }; return true })()`)
await page.focusTerminal()
await page.type('echo STREAM_MARK_OK')
await page.enter()
await sleep(300)
expect('FS-20: and the terminal goes on taking what is typed for real', await page.evaluate(`window.__typed.join('')`), `echo STREAM_MARK_OK${CR}`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
