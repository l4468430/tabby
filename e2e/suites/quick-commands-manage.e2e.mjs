// Managing quick commands where they are listed. The menu is the system's own, which
// no automation can click: showing it is replaced by taking down what it holds, while the right-click
// that asks for it is real, and so is everything each entry then does.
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

const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
const TOOLS = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tools`
const center = expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
const mouse = async (r, button, pressed, released) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  if (pressed) await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button, clickCount: 1 })
  if (released) await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button, clickCount: 1 })
}
const click = async (expr, wait = 350) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await mouse(r, 'left', true, true)
  await sleep(wait)
  return r
}
const rightClick = async (expr, wait = 400) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await mouse(r, 'right', true, true)
  await sleep(wait)
  return r
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(22)
  }
}
const names = () => page.evaluate(`(${TOOLS}).tools.quickCommands.map(c => c.name)`)
const panelNames = () => page.evaluate(`[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-item-name')].map(e => e.textContent.trim())`)
const barNames = () => page.evaluate(`[...document.querySelectorAll('session-tools-quick-command-bar .quick-bar-btn')].map(e => e.textContent.trim())`)
// the menu as it would be shown: [run, sep, edit, up, down, sep, delete]
const menu = () => page.evaluate(`(() => { const m = window.__menu; window.__menu = null; return m ? { at: window.__menuAt, labels: m.filter(i => i.type !== 'separator').map(i => i.label), enabled: m.filter(i => i.type !== 'separator').map(i => i.enabled) } : null })()`)
const pick = index => page.evaluate(`(() => { const m = window.__menu; window.__menu = null; const items = m.filter(i => i.type !== 'separator'); items[${index}].click(); return items[${index}].label })()`)
const RUN = 0
const EDIT = 1
const UP = 2
const DOWN = 3
const REMOVE = 4

// Showing the menu is replaced by taking down what it holds; the question before a deletion too
await page.evaluate(`(() => {
  const tools = ${TOOLS};
  tools.platform.popupContextMenu = (items, event) => {
    window.__menu = items.map(i => ({ label: i.label, type: i.type, enabled: i.enabled !== false, click: i.click }));
    window.__menuAt = event ? [Math.round(event.clientX), Math.round(event.clientY)] : null;
  };
  tools.platform.showMessageBox = async options => { window.__asked = options; return { response: window.__answer ?? 1 } };
  return true;
})()`)

// ---------------------------------------------------------- the floating panel
const boltIdx = await page.evaluate(`(() => [...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => /快捷命令|Quick commands/.test(b.getAttribute('ng-reflect-ngb-tooltip') || '')))()`)
await click(`document.querySelectorAll('button.btn-tab-bar')[${boltIdx}]`)
await page.until(`(() => { const p = document.querySelector('session-tools-quick-commands-panel'); return !!(p && !p.classList.contains('d-none')) })()`, 30, 100)
await sleep(500)
expect('QC-0: the panel lists the commands in the order they are kept', await panelNames(), ['alpha', 'bravo', 'charlie'])

const item = name => `[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-item')].find(e => e.querySelector('.qcp-item-name').textContent.trim() === ${JSON.stringify(name)})`

// a real right-click on the middle command asks for its menu, where the pointer is
const at = await rightClick(item('bravo'))
let m = await menu()
expect('QC-1: a right-click on a command asks for a menu with run, edit, up, down and delete, at the pointer', m, v => !!v && Math.abs(v.at[0] - at.x) <= 2 && Math.abs(v.at[1] - at.y) <= 2 && v.labels.length === 5 && v.enabled.every(Boolean))

// moving
await rightClick(item('bravo'))
await pick(UP)
await sleep(500)
expect('QC-2: "Move up" puts bravo first, in the settings and in the panel', { kept: await names(), shown: await panelNames() }, v => JSON.stringify(v.kept) === JSON.stringify(['bravo', 'alpha', 'charlie']) && JSON.stringify(v.shown) === JSON.stringify(['bravo', 'alpha', 'charlie']))

await rightClick(item('bravo'))
expect('QC-3: on the first command "Move up" is not offered, and "Move down" is', (await menu()).enabled, e => e[UP] === false && e[DOWN] === true)
await rightClick(item('bravo'))
await pick(DOWN)
await sleep(500)
expect('QC-4: "Move down" puts it back', await names(), ['alpha', 'bravo', 'charlie'])

await rightClick(item('charlie'))
expect('QC-5: on the last command "Move down" is not offered', (await menu()).enabled[DOWN], false)
await rightClick(item('charlie'))
await pick(DOWN)
await sleep(400)
expect('QC-6: what is not offered does nothing when asked for', await names(), ['alpha', 'bravo', 'charlie'])

// deleting, with the question first
await rightClick(item('charlie'))
await pick(REMOVE)
await sleep(500)
const asked = await page.evaluate(`(() => { const a = window.__asked; window.__asked = null; return a ? { type: a.type, message: a.message, buttons: a.buttons, defaultId: a.defaultId, cancelId: a.cancelId } : null })()`)
expect('QC-7: "Delete" asks first, naming the command, with Cancel as the answer on Escape', asked, a => !!a && a.type === 'warning' && /charlie/.test(a.message) && a.buttons.length === 2 && a.defaultId === 1 && a.cancelId === 1)
expect('QC-8: answered with Cancel, nothing is deleted', await names(), ['alpha', 'bravo', 'charlie'])
await page.evaluate(`(() => { window.__answer = 0; return true })()`)
await rightClick(item('charlie'))
await pick(REMOVE)
await sleep(500)
expect('QC-9: answered with Delete, the command is gone from the settings and from the panel', { kept: await names(), shown: await panelNames() }, v => JSON.stringify(v.kept) === JSON.stringify(['alpha', 'bravo']) && JSON.stringify(v.shown) === JSON.stringify(['alpha', 'bravo']))
await page.evaluate(`(() => { window.__answer = 1; return true })()`)

// editing
await rightClick(item('alpha'))
await pick(EDIT)
await page.until(`!!document.querySelector('ngb-modal-window input[type="text"]')`, 30, 150)
await sleep(400)
const opened = await page.evaluate(`(() => { const w = document.querySelector('ngb-modal-window'); return { title: w.querySelector('.modal-title')?.textContent.trim(), name: w.querySelector('input[type="text"]')?.value, command: w.querySelector('textarea')?.value } })()`)
expect('QC-10: "Edit" opens the dialog on that command', opened, o => /编辑|Edit/.test(o.title) && o.name === 'alpha' && o.command === 'echo ALPHA')
await page.evaluate(`(() => { const i = document.querySelector('ngb-modal-window input[type="text"]'); i.focus(); i.select(); return true })()`)
await typeText('ALPHA-RENAMED')
await click(`document.querySelector('ngb-modal-window .btn-primary')`, 600)
await page.until(`!document.querySelector('ngb-modal-window')`, 30, 150)
await sleep(400)
expect('QC-11: what is confirmed is kept in place, with the rest of the command as it was', { kept: await page.evaluate(`(${TOOLS}).tools.quickCommands.map(c => [c.name, c.command])`), shown: await panelNames() }, v => JSON.stringify(v.kept) === JSON.stringify([['ALPHA-RENAMED', 'echo ALPHA'], ['bravo', 'echo BRAVO']]) && v.shown[0] === 'ALPHA-RENAMED')
await page.shot(`${shotDir}/m3-01-panel.png`)

// running
await rightClick(item('bravo'))
await pick(RUN)
await sleep(1200)
expect('QC-12: "Run" sends the command to the terminal', await page.evaluate(`(() => { const t = ${TAB}; const b = t.frontend.xterm.buffer.active; const c = b.baseY + b.cursorY; let s = ''; for (let i = Math.max(0, c - 9); i <= Math.min(b.length - 1, c + 2); i++) s += (b.getLine(i)?.translateToString(true) || '') + '\\n'; return /echo BRAVO/.test(s) && /\\nBRAVO\\n/.test(s) })()`), true)

// ---------------------------------------------------------- the docked bar
await page.evaluate(`(() => { ${TOOLS}.setQuickCommandBarEnabled(true); return true })()`)
await page.until(`document.querySelectorAll('session-tools-quick-command-bar .quick-bar-btn').length >= 2`, 30, 100)
await sleep(500)
expect('QC-13: the bar lists the commands in the order they are kept', await barNames(), ['ALPHA-RENAMED', 'bravo'])
const barItem = name => `[...document.querySelectorAll('session-tools-quick-command-bar .quick-bar-btn')].find(e => e.textContent.trim() === ${JSON.stringify(name)})`
await rightClick(barItem('ALPHA-RENAMED'))
await pick(DOWN)
await sleep(500)
expect('QC-14: a right-click on a bar button moves the command, in the settings and on the bar', { kept: await names(), shown: await barNames() }, v => JSON.stringify(v.kept) === JSON.stringify(['bravo', 'ALPHA-RENAMED']) && JSON.stringify(v.shown) === JSON.stringify(v.kept))

// ---------------------------------------------------------- the settings page
// the panel floats over whatever tab is in front: it is put away with its button, so that it covers nothing there
await page.evaluate(`(() => { ${TOOLS}.addQuickCommand({ name: 'third', command: 'echo third', addNewLine: true }); return true })()`)
await sleep(400)
await click(`document.querySelectorAll('button.btn-tab-bar')[${boltIdx}]`)
await page.until(`(() => { const p = document.querySelector('session-tools-quick-commands-panel'); return !p || p.classList.contains('d-none') })()`, 30, 100)
const gearIdx = await page.evaluate(`(() => [...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || '')))()`)
await click(`document.querySelectorAll('button.btn-tab-bar')[${gearIdx}]`, 900)
const sectionOpened = await page.evaluate(`(() => { const item = [...document.querySelectorAll('.nav-link, button, a')].find(e => /会话工具|Session tools/.test(e.textContent || '')); if (item) item.click(); return !!item })()`)
await sleep(900)
const rows = () => page.evaluate(`[...document.querySelectorAll('button[ng-reflect-ngb-tooltip="在列表中下移"]')].map(b => b.closest('.d-flex.flex-column.gap-1')?.querySelector('input.form-control')?.value)`)
expect('QC-15: the settings page lists the commands, each with a way to move it', { opened: sectionOpened, rows: await rows() }, v => v.opened && JSON.stringify(v.rows) === JSON.stringify(['bravo', 'ALPHA-RENAMED', 'third']))
const arrow = (direction, index) => `[...document.querySelectorAll('button[ng-reflect-ngb-tooltip="在列表中${direction === 'up' ? '上移' : '下移'}"]')][${index}]`
expect('QC-16: the first row cannot move up and the last cannot move down', await page.evaluate(`(() => ({ firstUp: (${arrow('up', 0)}).disabled, lastDown: (${arrow('down', 2)}).disabled, firstDown: (${arrow('down', 0)}).disabled }))()`), { firstUp: true, lastDown: true, firstDown: false })
await click(arrow('down', 0), 600)
expect('QC-17: a real click on the down arrow moves the command, on the page and in the settings', { rows: await rows(), kept: await names() }, v => JSON.stringify(v.rows) === JSON.stringify(['ALPHA-RENAMED', 'bravo', 'third']) && JSON.stringify(v.kept) === JSON.stringify(v.rows))
await click(arrow('up', 1), 600)
expect('QC-18: and the up arrow moves it back', { rows: await rows(), kept: await names() }, v => JSON.stringify(v.rows) === JSON.stringify(['bravo', 'ALPHA-RENAMED', 'third']) && JSON.stringify(v.kept) === JSON.stringify(v.rows))
await page.shot(`${shotDir}/m3-02-settings.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
