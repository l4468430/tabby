// What the page keeps as tabs are opened, filled and closed, with the session tools on as the user
// has them: logging started by itself, rules of highlighting, the bridge, suggestions. A tab that
// is let go of is to leave nothing behind: a tab left in the tables holds its terminal and all it
// had for as long as the app runs, and hundreds of them, a day of serial ports opened and closed,
// made gigabytes. What is kept is read after the garbage is collected, so that it is what is held
// and not what is waiting to be collected.
//
// Local tabs first, opened from the toolbar. Then serial tabs on a COM port of the machine, picked
// in the profile picker as a user picks one, where there is one to open: TABBY_TEST_SERIAL_SKIP
// names those not to be opened. Nothing is wired to such a port, so what a device would print is
// given to the session by the suite.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
// A window on the desktop is focused while its tabs come and go, and the cursor of a focused
// terminal blinks: what a terminal let go of while it blinks keeps is held by the blink's timer,
// and is seen here only with the page taken for focused. The window of the instance is off the
// screen and has no focus of its own.
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
/** How often the cursor of a focused terminal blinks: the timer of the WebGL addon (@xterm/addon-webgl, 600 ms), and of nothing else in the app */
const BLINK_MS = 600
// Those timers are counted from here on: every interval of the blink made is kept on a list, and taken off when cleared
await page.evaluate(`(() => { window.__blinks = []; const set = window.setInterval, clear = window.clearInterval; window.setInterval = (fn, ms, ...rest) => { const id = set.call(window, fn, ms, ...rest); if (ms === ${BLINK_MS}) window.__blinks.push(id); return id }; window.clearInterval = id => { const at = window.__blinks.indexOf(id); if (at >= 0) window.__blinks.splice(at, 1); return clear.call(window, id) }; return true })()`)
/** Tabs a batch opens and closes; the lines each is given */
const TABS_A_BATCH = 5
const LOCAL_BATCHES = 3
const SERIAL_BATCHES = 2
const LINES = 2500
/** What a tab closed may leave behind at the most, over the batches after the first: in memory, and in nodes. A tab's nodes are a hundred: some wait for the page's own collecting, which is not asked for here, so a few may be counted still */
const MOST_MB_A_TAB = 1
const MOST_NODES_A_TAB = 40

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
await sleep(1200)

const evaluate = expr => page.evaluate(expr)
const center = async expr => evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
const click = async (expr, wait = 400) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr.slice(0, 160)} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
}
const ROOT = `ng.getComponent(document.querySelector('app-root'))`
/** The terminal tab in front */
const FRONT = `(() => { const t = ${ROOT}.app.activeTab; return t?.getFocusedTab ? t.getFocusedTab() : t })()`
const terminalTabs = () => evaluate(`(() => { const root = ${ROOT}; return root.app.tabs.flatMap(t => t.getAllTabs?.() ?? [t]).filter(t => !!t.session).length })()`)
/** For how many tabs the session tools hold a state: read off the service itself, through the compose bar that has it */
const statesHeld = () => evaluate(`(() => { const bar = document.querySelector('session-tools-compose-bar'); if (!bar) return null; const tools = ng.getComponent(bar).tools; return tools.states.size })()`)

await page.send('Performance.enable', {})
/** What the page holds, the garbage collected first */
const measure = async () => {
  await page.send('HeapProfiler.collectGarbage', {})
  await page.send('HeapProfiler.collectGarbage', {})
  await sleep(400)
  const heap = await page.send('Runtime.getHeapUsage', {})
  const dom = await page.send('Memory.getDOMCounters', {})
  return { mb: heap.usedSize / 1048576, nodes: dom.nodes, states: await statesHeld(), tabs: await terminalTabs(), blinks: await evaluate(`window.__blinks.length`) }
}
const say = (when, m) => console.log(`        ${when}: ${m.mb.toFixed(1)} MB, ${m.nodes} nodes, a state for ${m.states} of ${m.tabs} terminal tabs, ${m.blinks} blinking`)

/** The text a device or a host is taken to print: long lines, some with the words the rules of highlighting look for */
const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;_-/()[]{}='
let seed = 7
const next = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
const line = n => {
  let text = ''
  for (let i = 0; i < 90; i++) text += CHARS[next(CHARS.length)]
  const word = n % 97 === 0 ? ' ERROR: failed' : n % 31 === 0 ? ' ok' : n % 17 === 0 ? ' connected' : ''
  return `[${String(n % 100000).padStart(5, '0')}] ${word}${text}`
}
/** Gives the tab in front `count` lines through its session, in chunks, as output that keeps coming in */
const feed = async count => {
  const chunk = 200
  for (let at = 0; at < count; at += chunk) {
    const text = Array.from({ length: Math.min(chunk, count - at) }, (_, i) => line(at + i + 1)).join('\r\n') + '\r\n'
    await evaluate(`(() => { const t = ${FRONT}; t.session.emitOutput(Buffer.from(${JSON.stringify(text)}, 'utf8')); return true })()`)
    await sleep(25)
  }
  await sleep(300)
}
/** How many tabs the app has open, at the top */
const tabsAtTop = () => evaluate(`${ROOT}.app.tabs.length`)
/**
 * Waits for a tab to have opened on top of the `before` tabs there were, and to be in front: a
 * terminal with an open session. A tab in front with its session open is no sign of it: the one
 * that was in front before has its open all the same, while the new one is still opening; and the
 * new one is in front a moment before anything in it has the focus.
 */
const frontIsUp = async before => page.until(`(() => { const root = ${ROOT}; const t = ${FRONT}; return root.app.tabs.length > ${before} && !!(t && t.session && t.session.open && t.frontend) })()`, 80, 150)
const closeFront = async () => {
  await evaluate(`(async () => { const root = ${ROOT}; const split = root.app.activeTab; await root.app.closeTab(split, true); return true })()`)
  await sleep(500)
}
const openLocal = async () => {
  const before = await tabsAtTop()
  // the button does not wait for the tab it opens: waited for here
  await evaluate(`(async () => { const root = ${ROOT}; const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0]; await btn.run(); return true })()`)
  if (!await frontIsUp(before)) throw new Error('the local tab did not open')
}

const openProfilePicker = async () => {
  const button = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === (${ROOT}.leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label)`
  let open = false
  for (let attempt = 0; attempt < 3 && !open; attempt++) {
    await click(button, 1000)
    open = await evaluate(`/选择配置|Select profile/.test((document.querySelector('selector-modal input.form-control-lg')?.placeholder) ?? '')`)
  }
  if (!open) throw new Error('the profile picker did not open')
}
const selectorTitles = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
/**
 * Picks the row named `name` in the list that is open. `asked`, when given, is what the list's
 * field asks for: waited for, as the list before it may be a moment going while this one comes.
 */
const pickInList = async (name, asked = null) => {
  await page.until(`!!document.querySelector('selector-modal')`, 30, 150)
  if (asked !== null) {
    await page.until(`/选择串口|Select a serial port/.test([...document.querySelectorAll('selector-modal input.form-control-lg')].map(e => e.placeholder ?? '').join(' '))`, 30, 150)
    await page.until(`document.querySelectorAll('selector-modal').length === 1`, 20, 150)
  }
  const row = `[...document.querySelectorAll('selector-modal .list-group-item')].find(e => (e.querySelector('.title')?.textContent ?? '').trim() === ${JSON.stringify(name)})`
  // the rows of a list may be a moment behind the list itself
  await page.until(`!!(${row})`, 40, 150)
  const titles = await selectorTitles()
  if (!titles.includes(name)) {
    const shown = await evaluate(`[...document.querySelectorAll('selector-modal')].map(m => ({ asked: m.querySelector('input')?.placeholder ?? null, typed: m.querySelector('input')?.value ?? null, rows: m.querySelectorAll('.list-group-item').length, text: (m.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200) }))`)
    throw new Error(`${name} is not in the list: ${JSON.stringify(shown)}`)
  }
  await click(row, 800)
}
/** Whether the tab in front is the serial tab on `com`, its port open */
const frontIsSerialOn = com => evaluate(`(() => { const t = ${FRONT}; return !!(t && t.profile?.type === 'serial' && t.profile.options?.port === ${JSON.stringify(com)} && t.session?.open) })()`)
/**
 * Opens a serial tab as a user does: the profile that asks for its port, then the port in the list
 * of the ports. Opened once before, the profile is among the recent ones with the port it was
 * opened with, and asks for none: the tab comes at once.
 */
const openSerial = async com => {
  const before = await tabsAtTop()
  await openProfilePicker()
  await pickInList('MEMORY-PICK')
  let asked = false
  for (let i = 0; i < 20 && !asked; i++) {
    if (await evaluate(`[...document.querySelectorAll('selector-modal input.form-control-lg')].some(e => /选择串口|Select a serial port/.test(e.placeholder ?? ''))`)) {
      asked = true
    } else if (await frontIsSerialOn(com)) {
      return frontIsUp(before)
    }
    await sleep(150)
  }
  if (asked) {
    await pickInList(com, 'ports')
  }
  return frontIsUp(before)
}
/** The first port, as the picker lists them and not among those not to be opened, that opens; the tab that opened it is closed. None when none opens */
const firstSerialPort = async () => {
  const skip = (process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
  await openProfilePicker()
  const candidates = (await selectorTitles()).map(t => /^COM\d+/.exec(t)?.[0]).filter(Boolean).filter(p => !skip.includes(p.toUpperCase()))
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(400)
  for (const candidate of candidates) {
    const opened = await openSerial(candidate)
    // the tab that says so is closed: the port is to be free for the tabs of the batches
    await closeFront()
    if (opened) return candidate
  }
  return null
}

/**
 * Opens, fills and closes `count` tabs with `open`, and says whether what is left behind is
 * within bounds over the batches measured: the first is left out, as the page fills its caches on it.
 */
const churn = async (what, open, batches) => {
  const held = []
  for (let batch = 1; batch <= batches; batch++) {
    for (let n = 0; n < TABS_A_BATCH; n++) {
      await open()
      await feed(LINES)
      await closeFront()
    }
    held.push(await measure())
    say(`after ${batch * TABS_A_BATCH} ${what} tabs`, held[batch - 1])
  }
  const first = held[0]
  const last = held[held.length - 1]
  const tabs = (held.length - 1) * TABS_A_BATCH
  return {
    first, last, tabs,
    aTab: { mb: (last.mb - first.mb) / tabs, nodes: (last.nodes - first.nodes) / tabs },
    states: held.map(h => h.states),
    tabsOpen: held.map(h => h.tabs),
  }
}

const atStart = await measure()
say('at the start', atStart)

// ------------------------------------------------------------ local tabs, opened from the toolbar
const local = await churn('local', openLocal, LOCAL_BATCHES)
expect(`TM-1: the session tools hold a state for the terminal tabs that are open, and for none of the ${LOCAL_BATCHES * TABS_A_BATCH} closed`, [local.states, local.tabsOpen], ([states, tabs]) => states.length === LOCAL_BATCHES && states.every((s, i) => s === tabs[i]))
expect(`TM-2: and the page keeps little of a tab closed: under ${MOST_MB_A_TAB} MB a tab over the batches after the first (${local.aTab.mb.toFixed(2)} a tab)`, local.aTab.mb, mb => mb < MOST_MB_A_TAB)
expect(`TM-3: and few nodes: under ${MOST_NODES_A_TAB} a tab (${local.aTab.nodes.toFixed(1)} a tab)`, local.aTab.nodes, nodes => nodes < MOST_NODES_A_TAB)
await page.shot(`${shotDir}/tab-memory-1-local.png`)

// ------------------------------------------------------------ serial tabs, on a port of this machine
const com = await firstSerialPort()
if (!com) {
  console.log('SKIP  TM-4 to TM-6: no serial port on this machine to open')
} else {
  const serial = await churn(`serial (${com})`, async () => {
    if (!await openSerial(com)) {
      throw new Error(`${com} could not be opened a second time`)
    }
  }, SERIAL_BATCHES)
  expect(`TM-4: the session tools hold a state for the terminal tabs that are open, and for none of the ${SERIAL_BATCHES * TABS_A_BATCH} serial tabs closed`, [serial.states, serial.tabsOpen], ([states, tabs]) => states.length === SERIAL_BATCHES && states.every((s, i) => s === tabs[i]))
  expect(`TM-5: and the page keeps little of a serial tab closed: under ${MOST_MB_A_TAB} MB a tab over the batches after the first (${serial.aTab.mb.toFixed(2)} a tab)`, serial.aTab.mb, mb => mb < MOST_MB_A_TAB)
  expect(`TM-6: and few nodes: under ${MOST_NODES_A_TAB} a tab (${serial.aTab.nodes.toFixed(1)} a tab)`, serial.aTab.nodes, nodes => nodes < MOST_NODES_A_TAB)
  await page.shot(`${shotDir}/tab-memory-2-serial.png`)
}

// ------------------------------------------------------------ local tabs opened together, closed from the front
// As tabs are had at work: several open at once, and each one closed, or gone back to, has the one
// behind it shown again, its terminal drawn again by the renderer of the WebGL addon. A renderer
// made afresh then in place of the one still there has xterm let the first go without the timer
// of the cursor's blink, and the timer keeps the first, its terminal and its tab, for as long as
// the app runs. Of that the heap tells little, a terminal's scrollback being outside it: the
// timers of the blink alive are counted.
const beforeTogether = await measure()
say('before', beforeTogether)
for (let n = 0; n < TABS_A_BATCH; n++) {
  await openLocal()
  await feed(LINES)
}
await page.shot(`${shotDir}/tab-memory-3-together.png`)
for (let n = 0; n < TABS_A_BATCH; n++) {
  await closeFront()
}
// the blink of a terminal let go of while its cursor was to start blinking begins up to BLINK_MS after
await sleep(BLINK_MS + 200)
const together = await measure()
say(`after ${TABS_A_BATCH} local tabs opened together and closed from the front`, together)
expect(`TM-7: the session tools hold a state for the terminal tabs that are open then, and for none of the ${TABS_A_BATCH} closed`, [together.states, together.tabs], ([states, tabs]) => states === tabs)
expect(`TM-8: and the page keeps little of a tab closed: under ${MOST_MB_A_TAB} MB a tab (${((together.mb - beforeTogether.mb) / TABS_A_BATCH).toFixed(2)} a tab)`, together.mb - beforeTogether.mb, mb => mb < MOST_MB_A_TAB * TABS_A_BATCH)
expect(`TM-9: and few nodes: under ${MOST_NODES_A_TAB} a tab (${((together.nodes - beforeTogether.nodes) / TABS_A_BATCH).toFixed(1)} a tab)`, together.nodes - beforeTogether.nodes, nodes => nodes < MOST_NODES_A_TAB * TABS_A_BATCH)
expect(`TM-10: and the cursor of no terminal closed keeps blinking: at most the one timer of the terminal in front alive (${together.blinks})`, together.blinks, blinks => blinks <= 1)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
