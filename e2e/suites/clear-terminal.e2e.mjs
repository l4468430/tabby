// Clearing the terminal from its menu: a command typed for real, a right click made for real, the
// menu taken down as it would be shown, and its entry gone as clicking it would have it go. Also
// with the hotkey, pressed for real - bound in the config of this instance, for on Windows and
// Linux it comes bound to no key, which is why the menu has the entry.
//
// Two ways of clearing are told apart, as the tab tells them: a shell that keeps a picture of the
// screen of its own - PowerShell, and cmd with Clink, the local terminal here - is asked to clear
// it with Ctrl+L, and what was on the screen goes into the scrollback; any other session, a serial
// port here, has its buffer cleared on the spot and is told nothing.
import { TAB, connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const WANTED = (process.env.TABBY_TEST_SERIAL_CONTROL_PORT || 'COM1').toUpperCase()
const FE = `${TAB}.frontend`

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// a slow start leaves the page without its `ng` for a while: asked until the app is up, for a minute
if (!await page.until(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`, 200, 300)) {
  console.log('the app did not come up in a minute')
  page.close()
  process.exit(3)
}
if (!await page.until(`(() => { const t = ${TAB}; return !!(t && t.frontend && t.frontend.xterm && t.session && t.session.open) })()`, 80, 250)) {
  throw new Error('the terminal session never opened')
}
await sleep(1500)

const word = id => page.evaluate(`${TAB}.translate.instant(${JSON.stringify(id)})`)
const clearWord = await word('Clear terminal')
const pasteWord = await word('Paste')
const copyWord = await word('Copy')

/** Where a click goes in the terminal shown: its middle, or the middle of the element given */
const point = async (expr = `(${FE}).xterm.element.querySelector('.xterm-screen')`) => JSON.parse(await page.evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) }) })()`))
const mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
/** A right click made for real: the button going down and up. Told once the menu is asked for - the
 * menu of a tab waits for every provider of its entries, among them the ports of the machine */
const rightClick = async expr => {
    const r = await point(expr)
    await page.evaluate(`(() => { window.__menu = null; window.__menuAt = null; return true })()`)
    await mouse('mouseMoved', r.x, r.y)
    await mouse('mousePressed', r.x, r.y, { button: 'right', buttons: 2, clickCount: 1 })
    await mouse('mouseReleased', r.x, r.y, { button: 'right', buttons: 0, clickCount: 1 })
    await page.until(`!!window.__menu`, 40, 150)
    await sleep(300)
    return r
}
/** A key pressed for real, with Ctrl and Shift as given */
const key = async (k, code, vk, modifiers = 0) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(500)
}
const focusTerminal = async (expr = `(${FE}).xterm.textarea`) => {
  await page.evaluate(`(() => { ${expr}?.focus(); return true })()`)
  await sleep(200)
}

/** What the terminal of the tab shows: the screen, and the rows behind it */
const SHOWN = (tab = TAB) => `(() => { const t = ${tab}; if (!t?.frontend?.xterm) return null; const b = t.frontend.xterm.buffer.active; const text = row => (b.getLine(row)?.translateToString(true) || ''); const visible = [], back = []; for (let r = 0; r < b.baseY; r++) back.push(text(r)); for (let r = b.baseY; r < b.baseY + t.frontend.xterm.rows; r++) visible.push(text(r)); return { visible: visible.join('\\n'), back: back.join('\\n') } })()`
const shown = (tab) => page.evaluate(SHOWN(tab))

// ------------------------------------------------------------ the local terminal: a shell that clears its own screen
// showing the menu is replaced by taking down what it holds, and where it was asked for
await page.evaluate(`(() => {
  const t = ${TAB};
  window.__menu = null; window.__menuAt = null; window.__sent = [];
  t.platform.popupContextMenu = (items, event) => {
    window.__menu = items.map(i => ({ label: i.label, type: i.type, enabled: i.enabled !== false, click: i.click }));
    window.__menuAt = event ? [Math.round(event.clientX), Math.round(event.clientY)] : null;
  };
  // what is sent to the session is kept, that the Ctrl+L of the clearing be seen
  const send = t.sendInput.bind(t);
  t.sendInput = (data, fromTerminal) => { window.__sent.push(typeof data === 'string' ? data : Buffer.from(data).toString('latin1')); return send(data, fromTerminal) };
  return true;
})()`)

await focusTerminal()
await page.type('echo CLEAR_MARK_ONE')
await page.enter()
if (!await page.until(`(() => { const s = ${SHOWN()}; return !!s && (s.visible.includes('CLEAR_MARK_ONE') || s.back.includes('CLEAR_MARK_ONE')) })()`, 60, 250)) throw new Error('the command typed for real was not shown')
await sleep(500)
let v = await shown()
expect('CLR-1: a command typed for real is on the screen, before anything is cleared', v.visible.includes('CLEAR_MARK_ONE'), true)
const screen = await point()
const at = await rightClick()
expect('CLR-2: a right click made for real asks for the menu, at the click', await page.evaluate(`!!window.__menu && !!window.__menuAt`), true)
expect('CLR-3: and the click was inside the terminal shown', at, p => p.x >= screen.left && p.x <= screen.right && p.y >= screen.top && p.y <= screen.bottom)

const menu = await page.evaluate(`window.__menu?.map(i => i.type ?? 'item') ?? null`)
const labels = await page.evaluate(`window.__menu?.map(i => i.label) ?? null`)
expect('CLR-4: the menu says "Clear terminal" in the language of the interface, once', [labels.filter(l => l === clearWord).length, clearWord], ([n, text]) => n === 1 && text !== 'Clear terminal')
expect('CLR-5: in the section right after Copy and Paste, where what is on the screen is dealt with', [labels.indexOf(copyWord), labels.indexOf(pasteWord), labels.indexOf(clearWord)], ([copyAt, pasteAt, clearAt]) => copyAt >= 0 && pasteAt === copyAt + 1 && clearAt > pasteAt && menu.slice(pasteAt + 1, clearAt).every(type => type === 'separator'))
expect('CLR-6: as an entry to go, not a mark or a way to elsewhere', menu[labels.indexOf(clearWord)], 'item')
await page.shot(`${shotDir}/clear-terminal-1-menu-asked.png`)

// the entry is gone as clicking it would have it go
const wentLocal = await page.evaluate(`(() => { const item = window.__menu?.find(i => i.label === ${JSON.stringify(clearWord)}); if (!item) { return false } item.click(); return true })()`)
const cleared = wentLocal ? await page.until(`(() => { const s = ${SHOWN()}; return !s.visible.includes('CLEAR_MARK_ONE') })()`, 30, 150) : false
await sleep(500)
expect('CLR-7: the entry clears the screen: what was typed and what it printed are gone from it', cleared, true)
expect('CLR-8: a shell that clears its own screen is asked to: Ctrl+L went to it, and nothing else did', await page.evaluate(`window.__sent.filter(s => s.includes('\\u000c')).length`), 1)
// and the shell is none the worse: a command typed for real after it is echoed and answered
await page.type('echo CLEAR_MARK_NEXT')
await page.enter()
const goesOn = await page.until(`(() => { const s = ${SHOWN()}; return !!s && s.visible.split('CLEAR_MARK_NEXT').length > 2 })()`, 60, 250)
expect('CLR-9: and the terminal goes on after it: a command typed for real is echoed and answered', goesOn, true)

// ------------------------------------------------------------ the hotkey, pressed for real
await focusTerminal()
await page.type('echo CLEAR_MARK_TWO')
await page.enter()
if (!await page.until(`(() => { const s = ${SHOWN()}; return !!s && s.visible.includes('CLEAR_MARK_TWO') })()`, 60, 250)) throw new Error('the second command typed for real was not shown')
await sleep(500)
// Ctrl+Shift+K is bound to "Clear terminal" in the config of this instance
await key('K', 'KeyK', 75, 2 + 8)
const clearedByKey = await page.until(`(() => { const s = ${SHOWN()}; return !s.visible.includes('CLEAR_MARK_TWO') })()`, 30, 150)
await sleep(500)
expect('CLR-10: the hotkey does the same, from a real press of it', [clearedByKey, await page.evaluate(`window.__sent.filter(s => s.includes('\\u000c')).length`)], [true, 2])

// ------------------------------------------------------------ the menu of the tab's header is of the tab
// the header is of what holds the tab in the tab bar, a split of one pane here, and its menu asks the tab too
const headerLabels = await page.evaluate(`(async () => { const holder = ${TAB}.topmostParent; const el = [...document.querySelectorAll('tab-header')].find(h => ng.getComponent(h)?.tab === holder); return el ? (await ng.getComponent(el).buildContextMenu()).map(i => i.label) : null })()`)
expect('CLR-11: the menu of the tab\'s header is of the tab: it has no clearing', headerLabels, labels => Array.isArray(labels) && labels.length > 0 && !labels.includes(clearWord))

// ------------------------------------------------------------ a serial port: its buffer is cleared, and it is told nothing
// The port is TABBY_TEST_SERIAL_CONTROL_PORT, COM1 unless set: the port of the motherboard, to which
// usually nothing is wired. Only opened here; nothing is set on its lines, and nothing goes out.
const skip = (process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
const SERIAL = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
let serialOpened = false
if (skip.includes(WANTED)) {
  console.log(`        ${WANTED} is named in TABBY_TEST_SERIAL_SKIP: the serial part is not checked`)
} else {
  const click = async (expr, wait = 400) => {
    const r = await point(expr)
    await mouse('mouseMoved', r.x, r.y)
    await mouse('mousePressed', r.x, r.y, { button: 'left', buttons: 1, clickCount: 1 })
    await mouse('mouseReleased', r.x, r.y, { button: 'left', buttons: 0, clickCount: 1 })
    await sleep(wait)
  }
  const pickerIdx = await page.evaluate(`(() => { const root = ng.getComponent(document.querySelector('app-root')); return (root.leftToolbarButtons || []).findIndex(b => /配置|Profiles|connections/i.test(b.label || '')) })()`)
  await click(`document.querySelectorAll('button.btn-tab-bar')[${pickerIdx}]`)
  await page.until(`!!document.querySelector('selector-modal')`, 30, 150)
  await sleep(400)
  const titles = await page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
  if (!titles.some(title => title.startsWith(WANTED))) {
    await key('Escape', 'Escape', 27)
    console.log(`        ${WANTED} is not on this machine: the serial part is not checked`)
  } else {
    await click(`document.querySelectorAll('selector-modal .list-group-item')[${titles.findIndex(title => title.startsWith(WANTED))}]`, 800)
    // the baud rate is asked for unless this port was opened before
    if (await page.until(`!!document.querySelector('selector-modal')`, 10, 150)) {
      await page.type('115200')
      await page.enter()
    }
    serialOpened = await page.until(`(() => { const t = ${SERIAL}; return !!(t && t.session && t.session.open && t.frontend?.xterm) })()`, 60, 250)
    if (!serialOpened) throw new Error(`${WANTED} would not open`)

    // what would go out of the port is kept: the clearing must send nothing
    await page.evaluate(`(() => { const t = ${SERIAL}; window.__port = []; t.session.write = data => { window.__port.push([...data]) }; t.session.emitOutput(Buffer.from('CLEAR_MARK_THREE\\r\\nmore of it\\r\\n')); return true })()`)
    await page.until(`(${SHOWN(SERIAL)}).visible.includes('CLEAR_MARK_THREE')`, 30, 200)
    await sleep(500)
    expect('CLR-12: the serial tab has something on its screen to clear', (await shown(SERIAL)).visible.includes('CLEAR_MARK_THREE'), true)
    // the tab is shown in its place before it is clicked in: a click is sent where the terminal is drawn
    const SERIAL_SCREEN = `[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`
    await page.until(`(() => { const el = ${SERIAL_SCREEN}; const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && el.contains(hit) })()`, 40, 250)
    // what the page sees of the click from now on, to be told should no menu come of it
    await page.evaluate(`(() => {
      window.__seen = [];
      const chain = el => { const out = []; for (let e = el; e && out.length < 5; e = e.parentElement) out.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')); return out.join(' < ') };
      window.__seeClick = event => window.__seen.push(event.type + ' of button ' + event.button + ' at ' + event.clientX + ',' + event.clientY + ' on ' + chain(event.target));
      document.addEventListener('mousedown', window.__seeClick, true);
      document.addEventListener('mouseup', window.__seeClick, true);
      return true
    })()`)
    const serialScreen = await point(SERIAL_SCREEN)
    await rightClick(SERIAL_SCREEN)
    let serialMenu = await page.evaluate(`(() => ({ at: window.__menuAt, labels: window.__menu?.map(i => i.label) ?? null }))()`)
    const hasIt = s => Array.isArray(s.labels) && s.labels.filter(l => l === clearWord).length === 1 && s.at && s.at[0] >= serialScreen.left && s.at[0] <= serialScreen.right
    if (!hasIt(serialMenu)) {
      // no menu came: what the click landed on, what the page saw of it, and what is over the page
      serialMenu.found = await page.evaluate(`(() => { const el = document.elementFromPoint(${serialScreen.x}, ${serialScreen.y}); const chain = []; for (let e = el; e && chain.length < 6; e = e.parentElement) chain.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')); return { there: chain.join(' < '), seen: window.__seen, modals: [...document.querySelectorAll('selector-modal, .modal, .modal-backdrop, ngb-modal-backdrop')].map(e => e.tagName.toLowerCase() + '.' + e.className).slice(0, 4), pageHasFocus: document.hasFocus() } })()`)
    }
    expect('CLR-13: its menu has the clearing too, once, asked for where the serial terminal is', serialMenu, hasIt)
    const went = await page.evaluate(`(() => { const item = window.__menu?.find(i => i.label === ${JSON.stringify(clearWord)}); if (!item) { return false } item.click(); return true })()`)
    if (went) {
      await sleep(600)
      const after = await shown(SERIAL)
      expect('CLR-14: the entry clears what the port brought: the screen and the rows behind it', [after.visible.includes('CLEAR_MARK_THREE'), after.back.includes('CLEAR_MARK_THREE')], [false, false])
      expect('CLR-15: and nothing goes out of the port for it', await page.evaluate(`window.__port.length`), 0)
      await page.shot(`${shotDir}/clear-terminal-2-serial-cleared.png`)
    } else {
      console.log('        the rest of the serial part is not checked: there was no entry to go')
    }
  }
}

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
