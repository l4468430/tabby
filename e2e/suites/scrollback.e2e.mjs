// Scrolling back to read while the terminal keeps printing. The view stays where it was put, whether
// it was put there by the wheel, by the scrollbar dragged, by Shift+PageUp, or by a selection carried
// past the top edge of the screen — and where it was put is kept through a resize of the window,
// after which a shell asks the terminal where its cursor is. It follows the output again once the user
// goes back to the bottom or types. Rows printed below the view are counted, said by a notice over the
// bottom of the terminal that goes back down when clicked. Real mouse and key events; the output is
// printed through the session, as a program's would be.
import { connect, prepare, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
await prepare(page)
await page.refocus()

const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
const FE = `(${TAB}).frontend`
// where the view is: its first row, and the first row's text
const view = () => page.evaluate(`(() => { const b = ${FE}.xterm.buffer.active; return { top: b.viewportY, base: b.baseY, length: b.length, rows: ${FE}.xterm.rows, cursor: b.cursorY, line: (b.getLine(b.viewportY)?.translateToString(true) || '').trim().slice(0, 24) } })()`)
const pinned = () => page.evaluate(`${FE}.pinnedToBottom`)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
/** The view is away from the bottom, and not pinned: output to come must leave it there */
const away = async (label, by = 5) => {
  const v = await view()
  const pin = await pinned()
  expect(label, v, s => s.top < s.base - by && pin === false)
  return v
}
/** The view still shows the text it showed when `before` was read. Its row may have changed: with the scrollback full, rows are let go at the top as lines are printed or the screen is made shorter, and the text is kept where it is by the row moving up */
const holds = async (before, label) => {
  const now = await view()
  expect(label, { before: [before.top, before.line], now: [now.top, now.line] }, s => s.now[1] === s.before[1])
  return now
}
/** As `holds`, and on the same row as before, as nothing was let go */
const holdsRow = async (before, label) => {
  const now = await holds(before, label)
  expect(`${label.split(':')[0]}a: on the same row`, [before.top, now.top], ([a, b]) => a === b)
}
/** The view is at the bottom and pinned there: the output is followed */
const follows = async label => {
  const v = await view()
  const pin = await pinned()
  expect(label, v, s => s.top === s.base && pin === true)
}

let printed = 0
const printRaw = s => page.evaluate(`(() => { ${TAB}.session.emitOutput(Buffer.from(${JSON.stringify(s)}, 'utf8')); return true })()`)
/** Prints `n` lines, each `what` and its number, and waits until they are all in the buffer */
const print = async (what, n) => {
  const first = printed
  printed += n
  let s = ''
  for (let i = 0; i < n; i++) s += `${what} ${first + i}\r\n`
  await printRaw(s)
  const done = await page.until(`(() => { const b = ${FE}.xterm.buffer.active; const last = b.getLine(b.baseY + b.cursorY - 1)?.translateToString(true) || ''; return last.includes(${JSON.stringify(`${what} ${first + n - 1}`)}) })()`, n > 5000 ? 100 : 30, 200)
  await sleep(350)
  return done
}
/** Fast output: `times` bursts of `lines` lines, each followed by a pause, with something done between them */
const fastOutput = async (tag, times, lines, between) => {
  for (let i = 0; i < times; i++) {
    let s = ''
    for (let j = 0; j < lines; j++) s += `${tag} ${i}-${j}\r\n`
    await printRaw(s)
    await sleep(25)
    if (between) await between(i)
  }
  await sleep(800)
}
/** The text at the top of the view, read every frame while something goes on */
const watch = {
  start: () => page.evaluate(`(() => { window.__v = []; const fe = ${FE}; window.__wi = setInterval(() => { const b = fe.xterm.buffer.active; window.__v.push((b.getLine(b.viewportY)?.translateToString(true) || '').trim().slice(0, 24)) }, 16); return true })()`),
  stop: async () => [...new Set(await page.evaluate('clearInterval(window.__wi); window.__v'))],
}

const screenPoint = async () => JSON.parse(await page.evaluate(`(() => { const r = ${FE}.xterm.element.querySelector('.xterm-screen').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), top: Math.round(r.top) }) })()`))
const mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
/** The mouse wheel turned over the terminal, upwards for a negative amount */
const wheel = async (times, deltaY) => {
  const p = await screenPoint()
  for (let i = 0; i < times; i++) {
    await mouse('mouseWheel', p.x, p.top + 200, { deltaX: 0, deltaY })
    await sleep(60)
  }
  await sleep(300)
}
/** The thumb of the scrollbar pressed, moved `dy` pixels and let go */
const dragScrollbar = async dy => {
  const s = JSON.parse(await page.evaluate(`(() => { const s = ${FE}.xterm.element.querySelector('.xterm-scrollable-element .scrollbar.vertical .slider'); const r = s.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), track: s.parentElement.getBoundingClientRect().height }) })()`))
  const move = Math.sign(dy) * Math.min(Math.abs(dy), 2 * s.track)
  await mouse('mouseMoved', s.x, s.y)
  await mouse('mousePressed', s.x, s.y, { button: 'left', buttons: 1, clickCount: 1 })
  await sleep(60)
  for (let i = 1; i <= 20; i++) {
    await mouse('mouseMoved', s.x, s.y + move * i / 20, { button: 'left', buttons: 1 })
    await sleep(25)
  }
  await mouse('mouseReleased', s.x, s.y + move, { button: 'left', buttons: 0, clickCount: 1 })
  await sleep(400)
}
const press = async (key, windowsVirtualKeyCode, modifiers = 0) => {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode, modifiers })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode, modifiers })
  await sleep(400)
}
const backToBottom = async () => { await page.evaluate(`(() => { ${FE}.scrollToBottom(); return true })()`); await sleep(300) }
const resizeWindow = (height, width = 1280) => page.evaluate(`(() => { require('@electron/remote').getCurrentWindow().setBounds({ x: -4000, y: 100, width: ${width}, height: ${height} }); return true })()`)

// the view starts at the bottom, following
await print('line', 300)
let v = await view()
expect('SCB-1: the view is at the bottom, with lines behind it', v, s => s.top === s.base && s.base >= 200)
await follows('SCB-1a: and pinned there')

// ---- by the wheel
await wheel(3, -300)
v = await away('SCB-2: the wheel takes the view up, away from the bottom')
expect('SCB-2a: and it is not pinned', await pinned(), p => p === false)
await print('after-wheel', 50)
await holdsRow(v, 'SCB-3: output that comes then leaves the view where the wheel put it')

// ---- by the scrollbar dragged, the wheel untouched
await backToBottom()
await dragScrollbar(-200)
v = await away('SCB-4: the scrollbar dragged up takes the view up', 10)
await print('after-drag', 50)
await holdsRow(v, 'SCB-5: output that comes then leaves the view where the scrollbar was dragged to')

// ---- by Shift+PageUp, the wheel untouched
await backToBottom()
await press('PageUp', 33, 8)
v = await away('SCB-6: Shift+PageUp takes the view up', 10)
await print('after-page', 50)
await holdsRow(v, 'SCB-7: output that comes then leaves the view where Shift+PageUp put it')

// ---- by a selection carried past the top edge of the screen
await backToBottom()
await print('before-select', 200)
{
  const p = await screenPoint()
  await mouse('mouseMoved', p.x, p.top + 20)
  await mouse('mousePressed', p.x, p.top + 20, { button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= 12; i++) {
    await mouse('mouseMoved', p.x, p.top - 60 * i, { button: 'left', buttons: 1 })
    await sleep(120)
  }
  await mouse('mouseReleased', p.x, p.top - 720, { button: 'left', buttons: 0, clickCount: 1 })
  await sleep(300)
}
// read once the drag is over: while the button is held past the edge the view is still being taken up
v = await away('SCB-8: a selection carried past the top edge takes the view up', 10)
await print('after-select', 50)
await holdsRow(v, 'SCB-9: output that comes then leaves the view where the selection carried it')
await page.evaluate(`(() => { ${FE}.xterm.clearSelection(); return true })()`)

// ---- back at the bottom by hand, the view follows again
await backToBottom()
await dragScrollbar(-200)
await dragScrollbar(2000)
expect('SCB-10: the scrollbar dragged back down to the bottom pins the view again', await pinned(), p => p === true)
await print('after-return', 50)
await follows('SCB-11: and the output is followed again')

await backToBottom()
await press('PageUp', 33, 8)
await press('PageDown', 34, 8)
await follows('SCB-12: Shift+PageDown back to the bottom pins the view again')
await print('after-return', 50)
await follows('SCB-13: and the output is followed again')

// ---- fast output
await backToBottom()
await dragScrollbar(-200)
v = await view()
await watch.start()
await fastOutput('burst-a', 40, 200)
let seen = await watch.stop()
await holdsRow(v, 'SCB-14: through 8000 lines printed fast, the view does not move')
expect('SCB-14a: the row read the whole time at its top is the one that was there', seen, s => s.length === 1 && s[0] === v.line)
expect('SCB-14b: with all the lines printed', (await view()).base - v.base, n => n >= 8000)

await backToBottom()
await watch.start()
await fastOutput('burst-b', 40, 200)
seen = await watch.stop()
expect('SCB-15: at the bottom, fast output is followed: every row at the top is a new one', seen, s => s.filter(line => !line.startsWith('burst-b')).length <= 2)
await follows('SCB-15a: and the view ends at the bottom')

await watch.start()
await fastOutput('burst-c', 20, 400, i => { if (i % 5 === 0) return resizeWindow([700, 900, 760, 900][i / 5]) })
seen = await watch.stop()
expect('SCB-16: at the bottom, fast output is followed through four resizes of the window', seen, s => s.filter(line => !line.startsWith('burst-c')).length <= 3)
await follows('SCB-16a: and the view ends at the bottom')

await backToBottom()
await wheel(3, -300)
v = await view()
await watch.start()
await fastOutput('burst-d', 20, 400, i => { if (i % 5 === 0) return resizeWindow([700, 900, 760, 900][i / 5]) })
seen = await watch.stop()
await holds(v, 'SCB-17: scrolled back by the wheel, fast output and four resizes of the window leave the view on the same text')
expect('SCB-17a: with that text at its top the whole time', seen, s => s.length === 1 && s[0] === v.line)
await resizeWindow(900)
await sleep(600)

// ---- the window made another size while scrolled back
await backToBottom()
await dragScrollbar(-200)
v = await view()
await printRaw('\x1b[6n')
await sleep(500)
expect('SCB-18: the terminal is asked where its cursor is, as a shell asks after a resize, and answers', await page.evaluate(`${TAB}.recentInputs`), r => /\x1b\[\d+;\d+R$/.test(r))
await holds(v, 'SCB-19: its answer does not take the view back to the bottom')

await resizeWindow(760)
await page.until(`(${FE}.xterm.rows) < 40`, 30, 200)
await sleep(900)
let now = await holds(v, 'SCB-20: the window made smaller while scrolled back leaves the view on the same text')
expect('SCB-20a: away from the bottom, and not pinned', [now, await pinned()], ([n, pin]) => n.top < n.base - 5 && pin === false)
// the scrollback being full, the shorter screen lets rows go at the top: the text stays, and the row is fewer by as many
expect('SCB-20b: the row is fewer by the rows let go at the top', { letGo: Math.max(0, v.length - 25000 - now.rows), from: v.top, to: now.top }, s => s.to === s.from - s.letGo)
await resizeWindow(760, 1100)
await sleep(900)
await resizeWindow(900, 1400)
await sleep(900)
await resizeWindow(900)
await page.until(`(${FE}.xterm.rows) > 40`, 30, 200)
await sleep(600)
await holds(v, 'SCB-21: made narrower and shorter, then wider, then as it was, still on the same text')

// ---- a key typed brings the view back, as the setting says
await page.focusTerminal()
await page.type('echo SCB_TYPED')
await page.enter()
const said = await page.until(`(() => { const b = ${FE}.xterm.buffer.active; for (let r = Math.max(0, b.length - 80); r < b.length; r++) { if (/^\\s*SCB_TYPED\\s*$/.test(b.getLine(r)?.translateToString(true) || '')) return true } return false })()`, 40, 250)
// not said: what the last rows show, what went to the session, and what has the focus, to tell why
const found = said ? true : await page.evaluate(`(() => { const b = ${FE}.xterm.buffer.active; const rows = []; for (let r = Math.max(0, b.length - 8); r < b.length; r++) rows.push(b.getLine(r)?.translateToString(true) ?? ''); const a = document.activeElement; return { lastRows: rows, recentInputs: ${TAB}.recentInputs, focus: a ? a.tagName.toLowerCase() + '.' + String(a.className).split(/\\s+/).slice(0, 2).join('.') : null } })()`)
expect('SCB-22: the command typed for real is run, and says its word', found, s => s === true)
await follows('SCB-23: typing brought the view back to the bottom, and it follows the output')
await sleep(400)

// ---- the scrollback filled while scrolled back: the text stays where it is
expect('SCB-24: 26000 lines are printed, more than the scrollback holds', await print('fill', 26000), done => done === true)
await backToBottom()
// the thumb of the scrollbar is too thin to hold by then: the view is put near the top, as a scroll puts it
await page.evaluate(`(() => { ${FE}.xterm.scrollToLine(120); return true })()`)
await sleep(400)
v = await away('SCB-25: with the scrollback full, the view is near its top', 1000)
await print('more', 60)
await holds(v, 'SCB-26: lines let go at the top do not move the text in the view')
expect('SCB-26a: the view is that many rows nearer the top, the text the same', (await view()).top, top => top === v.top - 60)

// ---- a full-screen program and back
await backToBottom()
await wheel(3, -300)
v = await away('SCB-27: the wheel takes the view up again')
await printRaw('\x1b[?1049hfull screen program\r\n')
await sleep(400)
expect('SCB-28: the alternate screen is shown', await page.evaluate(`${FE}.xterm.buffer.active.type`), t => t === 'alternate')
await printRaw('\x1b[?1049l')
await sleep(500)
await holds(v, 'SCB-29: back from the alternate screen, the view is where it was')
await print('after-alt', 50)
await holds(v, 'SCB-30: and output that comes then leaves it there')

// ---- the notice that rows were printed below the view, and back down with one click of it
const NOTICE = `${FE}.xterm.element.parentElement.querySelector('.new-output-notice')`
/** The page redrawn, as a real movement of the pointer over the terminal brings about: what the suite changes from outside is not redrawn by itself */
const settle = async () => {
  const p = await screenPoint()
  await mouse('mouseMoved', p.x, p.top + 100)
  await sleep(350)
}
/** Whether the notice is shown, what it says, and what the tab counts */
const notice = async () => {
  await settle()
  return page.evaluate(`(() => { const el = ${NOTICE}; return { shown: !!el, text: el ? el.textContent.replace(/\\s+/g, ' ').trim() : null, count: ${TAB}.newRowsBelow } })()`)
}
/** What the interface says for a text with its parameters */
const says = (id, params) => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)}, ${JSON.stringify(params)})`)
/** The rows between the bottom of the view and the bottom of the screen: one more for each row printed while scrolled back, a line wrapped over several rows by each of them */
const below = () => page.evaluate(`(() => { const b = ${FE}.xterm.buffer.active; return b.baseY - b.viewportY })()`)
const noticeRect = async () => {
  await settle()
  return JSON.parse(await page.evaluate(`(() => { const el = ${NOTICE}; if (!el) return 'null'; const r = el.getBoundingClientRect(); const c = el.parentElement.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), fromRight: Math.round(c.right - r.right), fromBottom: Math.round(c.bottom - r.bottom), w: Math.round(r.width), h: Math.round(r.height), seen: r.top > c.top + c.height / 2 }) })()`))
}
const gone = (label, actual) => expect(label, actual, s => s.shown === false && s.count === 0)

await backToBottom()
gone('SCB-31: at the bottom, nothing is counted as printed below the view', await notice())
await print('notice', 30)
gone('SCB-31a: and rows printed while the view is at the bottom do not bring the notice', await notice())

await wheel(3, -300)
v = await away('SCB-32: the wheel takes the view up')
expect('SCB-32a: with no output since, no notice is shown', await notice(), s => s.shown === false && s.count === 0)
await print('notice', 7)
expect('SCB-33: rows printed while the view is scrolled back bring the notice, counting them', [await notice(), await says('New lines: {count}', { count: 7 })], ([s, text]) => s.shown === true && s.count === 7 && s.text === text)
await holds(v, 'SCB-33a: and the view stays where it was')
await print('notice', 5)
expect('SCB-34: more rows printed are added to the count', (await notice()).count, 12)
// over the bottom right of the terminal, in its box, and inside what is seen of it
const rect = await noticeRect()
expect('SCB-34a: the notice is over the bottom right of the terminal', rect, r => r.w > 40 && r.h >= 20 && r.h <= 40 && r.fromRight >= 10 && r.fromRight <= 40 && r.fromBottom >= 5 && r.fromBottom <= 30 && r.seen === true)
await page.shot(`${shotDir}/scrollback-notice.png`)

// a line longer than the screen is wide takes several rows: each is counted
const cols = await page.evaluate(`${FE}.xterm.cols`)
const rowsOfIt = Math.ceil((cols * 2 + 10) / cols) + 1
const wasBelow = await below()
const wasCount = (await notice()).count
await printRaw(`${'w'.repeat(cols * 2 + 10)}\r\nshort\r\n`)
await sleep(500)
expect('SCB-35: a line wrapped over several rows is counted by its rows, as the view is now that many rows from the bottom', [(await below()) - wasBelow, (await notice()).count - wasCount], ([a, b]) => a === rowsOfIt && b === rowsOfIt)

await wheel(20, 300)
await follows('SCB-36: the wheel takes the view back to the bottom')
gone('SCB-36a: and the notice goes with it', await notice())

await wheel(3, -300)
await away('SCB-37: the wheel takes the view up again')
await print('notice', 4)
expect('SCB-38: the count starts again from the bottom: four rows this time', (await notice()).count, 4)
const nr = await noticeRect()
await mouse('mouseMoved', nr.x, nr.y)
await page.until(`!!document.querySelector('.tooltip.show .tooltip-inner')`, 20, 150)
expect('SCB-39: the pointer resting on the notice is told what it does', await page.evaluate(`document.querySelector('.tooltip.show .tooltip-inner')?.textContent.trim() ?? null`), await says('Click to go back to the bottom'))
await mouse('mousePressed', nr.x, nr.y, { button: 'left', buttons: 1, clickCount: 1 })
await mouse('mouseReleased', nr.x, nr.y, { button: 'left', buttons: 0, clickCount: 1 })
await sleep(500)
await follows('SCB-40: a real click on the notice takes the view back to the bottom')
gone('SCB-40a: and the notice goes with it', await notice())
expect('SCB-41: and the keys still go to the terminal, which keeps the focus', await page.evaluate(`(() => { const fe = ${FE}; return fe.xterm.element.contains(document.activeElement) })()`), true)

// ---- a change of the window's size moves rows, and is not output
await backToBottom()
await dragScrollbar(-200)
await away('SCB-42: the scrollbar dragged up takes the view up')
await print('notice', 5)
expect('SCB-42a: five rows are counted', (await notice()).count, 5)
await resizeWindow(760)
await page.until(`(${FE}.xterm.rows) < 40`, 30, 200)
await sleep(900)
await resizeWindow(900)
await page.until(`(${FE}.xterm.rows) > 40`, 30, 200)
await sleep(900)
expect('SCB-43: the window made shorter and as it was again leaves the count as it was', [await notice(), await pinned()], ([s, pin]) => s.shown === true && s.count === 5 && pin === false)

// ---- a key typed for real brings the view back, as the setting says, and the notice goes
await page.focusTerminal()
await page.enter()
await sleep(800)
await follows('SCB-44: a key typed for real takes the view back to the bottom')
gone('SCB-44a: and the notice goes with it', await notice())
// the shell drew its prompt higher up when the window was made taller, as cmd does, and rows printed
// on the blank ones under it move the cursor without scrolling: rows are brought under it, so that a
// row printed from here on scrolls one
await printRaw('\r\n'.repeat(60))
await sleep(500)
await backToBottom()
gone('SCB-44b: back at the bottom, the notice is not shown', await notice())
await wheel(3, -300)
await away('SCB-45: the wheel takes the view up')
await print('notice', 10)
expect('SCB-46: ten rows printed are ten rows counted', (await notice()).count, 10)
await printRaw('\rprogress 50%')
await sleep(400)
expect('SCB-47: a line rewritten in place adds no row to the count', (await notice()).count, 10)

// ---- at the very top of a scrollback that is full: the view cannot go further up, and the rows are counted all the same
await page.evaluate(`(() => { ${FE}.xterm.scrollToLine(0); return true })()`)
await sleep(400)
await away('SCB-48: with the scrollback full, the view is at its very top', 1000)
await print('notice', 10)
expect('SCB-49: rows printed there are counted too, on top of those before', (await notice()).count, 20)
expect('SCB-49a: with the view still at the top, as far up as it goes', (await view()).top, 0)

// ---- a full-screen program, and back: nothing is counted on its screen, and what was counted stays
await printRaw('\x1b[?1049h')
await printRaw('alt line\r\n'.repeat(20))
await sleep(500)
expect('SCB-50: on the alternate screen, which has nothing to scroll back to, rows are not counted', (await notice()).count, 20)
await printRaw('\x1b[?1049l')
await sleep(500)
await print('notice', 5)
expect('SCB-51: back from it, the view is where it was, and rows are counted as before', [await view(), await notice()], ([s, n]) => s.top === 0 && n.count === 25 && n.shown === true)
expect('SCB-51a: the view is not at the bottom, and not pinned', [await pinned()], ([pin]) => pin === false)

await page.evaluate(`(() => { ${FE}.clear(); return true })()`)
await sleep(400)
expect('SCB-52: clearing the terminal takes the view to the bottom, and the notice goes', [await notice(), await pinned()], ([s, pin]) => s.shown === false && s.count === 0 && pin === true)
await print('notice', 30)
await follows('SCB-53: and the output is followed again')

await page.shot(`${shotDir}/scrollback.png`)
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
