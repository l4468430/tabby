// Real mouse & keyboard check of deleting quick commands in the panel: one from the button on its
// row, or several together once they are picked out. The question before a deletion is the system's
// own, which no automation can click: asking it is replaced by taking down what it asks, while the
// click that asks, and everything after the answer, are real.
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
const P = `document.querySelector('session-tools-quick-commands-panel')`
const CR = String.fromCharCode(13)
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
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, modifiers = 0, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(250)
}
const row = name => `[...${P}.querySelectorAll('.qcp-row')].find(r => r.querySelector('.qcp-item-name')?.textContent.trim() === ${JSON.stringify(name)})`
const item = name => `${row(name)}?.querySelector('.qcp-item')`
const del = name => `${row(name)}?.querySelector('.qcp-item-delete')`
const multiBtn = `${P}.querySelector('.qcp-search-row .qcp-icon-action')`
const filterBox = `${P}.querySelector('.qcp-search-row input')`
const selectAllBtn = `${P}.querySelector('.qcp-actions button.btn-secondary')`
const deleteSelectedBtn = `${P}.querySelector('.qcp-actions button.btn-danger')`
const closeBtn = `[...${P}.querySelectorAll('.qcp-win-controls button')].find(b => /关闭|Close/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`
const names = () => page.evaluate(`(${TOOLS}).tools.quickCommands.map(c => c.name)`)
const panelNames = () => page.evaluate(`[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-item-name')].map(e => e.textContent.trim())`)
const join = list => list.join()
const state = () => page.evaluate(`(() => {
  const p = ${P}; const c = ng.getComponent(p);
  const buttons = [...p.querySelectorAll('.qcp-actions button')].map(b => ({ text: b.textContent.replace(/\\s+/g, ' ').trim(), disabled: b.disabled, tip: b.getAttribute('ng-reflect-ngb-tooltip') || '' }));
  const multi = p.querySelector('.qcp-search-row .qcp-icon-action');
  return {
    selecting: c.selecting, selectedCount: c.selectedCount, allShownSelected: c.allShownSelected,
    picked: [...p.querySelectorAll('.qcp-row')].map(r => ({ name: r.querySelector('.qcp-item-name').textContent.trim(), picked: r.classList.contains('selected') })),
    checks: p.querySelectorAll('.qcp-row .qcp-check').length, rowDeleteButtons: p.querySelectorAll('.qcp-item-delete').length,
    multi: !!multi, multiTip: multi ? (multi.getAttribute('ng-reflect-ngb-tooltip') || '') : '',
    filter: p.querySelector('.qcp-search-row input').value,
    focusInFilter: document.activeElement === p.querySelector('.qcp-search-row input'),
    buttons, empty: p.querySelector('.qcp-empty')?.textContent.trim() || '',
  };
})()`)
// How much the terminal holds: a click meant to pick a command out must not run it
const termSize = () => page.evaluate(`(() => { const b = ${TAB}.frontend.xterm.buffer.active; let n = 0; for (let i = 0; i < b.length; i++) n += (b.getLine(i)?.translateToString(true) || '').trim().length; return n })()`)
const asked = () => page.evaluate(`(() => { const a = window.__asked; window.__asked = null; return a ? { type: a.type, message: a.message, detail: a.detail, buttons: a.buttons, defaultId: a.defaultId, cancelId: a.cancelId } : null })()`)
const answer = value => page.evaluate(`(() => { window.__answer = ${value}; return true })()`)

// Asking the system's question is replaced by taking down what is asked; Cancel is the answer unless set
await page.evaluate(`(() => {
  const tools = ${TOOLS};
  tools.platform.showMessageBox = async options => { window.__asked = options; return { response: window.__answer ?? 1 } };
  return true;
})()`)

const boltIdx = await page.evaluate(`[...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => /快捷命令|Quick commands/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`)
const openPanel = async () => {
  await click(`document.querySelectorAll('button.btn-tab-bar')[${boltIdx}]`)
  await page.until(`(() => { const p = ${P}; return !!(p && !p.classList.contains('d-none')) })()`, 30, 100)
  await sleep(400)
}
await openPanel()

// ------------------------------------------------------------ before any picking out
let s = await state()
expect('MD-1: the panel lists the four commands, each with a delete button, and a way to delete several in the search row', s, v =>
  join(v.picked.map(p => p.name)) === 'alpha,bravo,charlie,delta' && v.rowDeleteButtons === 4 && v.multi && !v.selecting && v.checks === 0 && v.selectedCount === 0)
expect('MD-2: the tooltips of the two ways to delete are in the language of the interface', { multi: s.multiTip, row: await page.evaluate(`(${del('bravo')})?.getAttribute('ng-reflect-ngb-tooltip') || ''`) }, v =>
  v.multi.length > 0 && !/Delete several/.test(v.multi) && v.row.length > 0 && !/^Delete$/.test(v.row))
expect('MD-3: while nothing is being picked out the buttons are Record / Stop / Add', s.buttons.map(b => b.text).join('|'), t => /录制|Record/.test(t) && /添加|Add/.test(t))

await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
await sleep(450)
const hidden = await page.evaluate(`(${del('bravo')}) ? getComputedStyle(${del('bravo')}).opacity : null`)
const over = await center(row('bravo'))
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: over.x, y: over.y })
await sleep(450)
const shown = await page.evaluate(`getComputedStyle(${del('bravo')}).opacity`)
expect('MD-4: the delete button of a row shows when the row is pointed at, and not before', { hidden, shown }, v => v.hidden === '0' && v.shown === '1')

// ------------------------------------------------------------ one command, from the button on its row
await click(del('delta'))
await sleep(300)
const q1 = await asked()
expect('MD-5: the delete button of a row asks first, naming the command, with Cancel as the answer on Escape', q1, a =>
  !!a && a.type === 'warning' && /delta/.test(a.message) && a.buttons.length === 2 && a.defaultId === 1 && a.cancelId === 1)
expect('MD-6: answered with Cancel, the command stays', { kept: await names(), shown: await panelNames() }, v => v.kept.length === 4 && v.shown.includes('delta'))
await answer(0)
await click(del('delta'))
await sleep(600)
expect('MD-7: answered with Delete, that command alone is gone from the settings and from the panel', { kept: await names(), shown: await panelNames() }, v =>
  join(v.kept) === 'alpha,bravo,charlie' && join(v.shown) === 'alpha,bravo,charlie')
await answer(1)
await asked()

// ------------------------------------------------------------ picking several out
await click(multiBtn)
s = await state()
expect('MD-8: the button in the search row starts picking commands out: checks on the rows, Select all / Delete selected / Cancel for Record / Stop / Add, the text box focused', s, v =>
  v.selecting && v.checks === 3 && v.rowDeleteButtons === 0 && v.selectedCount === 0 && v.focusInFilter && v.buttons.length === 3 &&
  /全选|Select all/.test(v.buttons[0].text) && /0/.test(v.buttons[1].text) && v.buttons[1].disabled && /取消|Cancel/.test(v.buttons[2].text))
const want = await page.evaluate(`(() => { const t = ${TOOLS}.translate; return { none: t.instant('Pick out the quick commands to delete'), all: t.instant('Pick out every quick command in the list, or none'), some2: t.instant('Delete the {count} quick commands picked out', { count: 2 }) } })()`)
expect('MD-9: the tooltips of the picking-out buttons are in the language of the interface', { tips: s.buttons.map(b => b.tip), want }, v => v.tips[0] === v.want.all && v.tips[1] === v.want.none)

// the keyboard, while the text box has the focus: the row it is on is the first
await key('ArrowDown', 'ArrowDown', 40)
await key('Enter', 'Enter', 13, 0, CR)
expect('MD-10: Enter picks out the row the keyboard is on, in place of running it', await state(), v => v.selectedCount === 1 && v.picked.find(p => p.name === 'bravo').picked)
await key('Enter', 'Enter', 13, 0, CR)
expect('MD-11: Enter on it again unpicks it', (await state()).selectedCount, 0)

// the mouse
const before = await termSize()
await click(item('bravo'))
await click(item('charlie'))
s = await state()
expect('MD-12: a real click on a row picks it out, and "Delete selected" counts what is picked out and comes into use', s, v =>
  v.selectedCount === 2 && join(v.picked.filter(p => p.picked).map(p => p.name)) === 'bravo,charlie' && /2/.test(v.buttons[1].text) && !v.buttons[1].disabled && v.buttons[1].tip === want.some2)
expect('MD-13: and nothing was sent to the terminal', await termSize(), before)
await click(item('bravo'))
expect('MD-14: a click on a picked-out row unpicks it', (await state()).selectedCount, 1)
await click(selectAllBtn)
s = await state()
expect('MD-15: "Select all" picks out every command in the list and offers "Deselect all"', s, v => v.selectedCount === 3 && v.allShownSelected && v.picked.every(p => p.picked) && /取消全选|Deselect all/.test(v.buttons[0].text))
await click(selectAllBtn)
s = await state()
expect('MD-16: "Deselect all" unpicks them all, and "Delete selected" goes out of use', s, v => v.selectedCount === 0 && v.buttons[1].disabled && /全选|Select all/.test(v.buttons[0].text))

// with a filter on
await click(item('alpha'))
await click(filterBox)
await typeText('arl')
await sleep(350)
s = await state()
expect('MD-17: with a filter typed in the box, the list shows what matches, and what was picked out stays picked out', s, v => v.filter === 'arl' && v.picked.length === 1 && v.picked[0].name === 'charlie' && v.selectedCount === 1 && !v.allShownSelected)
await click(selectAllBtn)
s = await state()
expect('MD-18: "Select all" takes the list as the filter leaves it; what is picked out and not shown stays picked out', s, v => v.selectedCount === 2 && v.allShownSelected && v.picked[0].picked)
await click(selectAllBtn)
expect('MD-19: "Deselect all" likewise leaves what is not shown picked out', (await state()).selectedCount, 1)
await click(filterBox)
await key('Delete', 'Delete', 46)
expect('MD-20: Delete in a box with something to edit edits the box and asks nothing', { asked: await asked(), filter: (await state()).filter }, v => !v.asked && v.filter === 'arl')
await key('Escape', 'Escape', 27)
expect('MD-21: Escape empties the filter first and goes on picking out', await state(), v => v.filter === '' && v.selecting && v.selectedCount === 1)
await key('Escape', 'Escape', 27)
expect('MD-22: Escape again ends the picking out, nothing deleted', { s: await state(), kept: await names() }, v => !v.s.selecting && v.s.checks === 0 && v.s.selectedCount === 0 && v.s.rowDeleteButtons === 3 && join(v.kept) === 'alpha,bravo,charlie')

// ------------------------------------------------------------ deleting what is picked out
await click(multiBtn)
await click(item('bravo'))
await click(item('charlie'))
await click(deleteSelectedBtn)
await sleep(400)
const q2 = await asked()
expect('MD-23: "Delete selected" asks once, saying how many and which, with Cancel as the answer on Escape', q2, a =>
  !!a && a.type === 'warning' && /2/.test(a.message) && a.detail === 'bravo, charlie' && a.buttons.length === 2 && a.defaultId === 1 && a.cancelId === 1)
s = await state()
expect('MD-24: answered with Cancel, nothing is deleted and the picking out goes on with what was picked out', { kept: await names(), selecting: s.selecting, count: s.selectedCount }, v => join(v.kept) === 'alpha,bravo,charlie' && v.selecting && v.count === 2)
await page.shot(`${shotDir}/md-01-selecting.png`)
await answer(0)
await click(deleteSelectedBtn)
await sleep(700)
s = await state()
expect('MD-25: answered with Delete, they are gone from the settings and from the panel, the others keep their order, and the picking out ends', { kept: await names(), shown: await panelNames(), selecting: s.selecting, checks: s.checks }, v =>
  join(v.kept) === 'alpha' && join(v.shown) === 'alpha' && !v.selecting && v.checks === 0)
await answer(1)

// the Delete key in the empty box
await click(multiBtn)
await key('Enter', 'Enter', 13, 0, CR)
expect('MD-26: Enter picks out the only command', (await state()).selectedCount, 1)
await key('Delete', 'Delete', 46)
await sleep(400)
expect('MD-27: Delete in the empty box asks before deleting what is picked out', await asked(), a => !!a && a.detail === 'alpha' && a.defaultId === 1)
expect('MD-28: answered with Cancel it stays, still picked out', { s: await state(), kept: await names() }, v => v.s.selecting && v.s.selectedCount === 1 && join(v.kept) === 'alpha')
await answer(0)
await key('Delete', 'Delete', 46)
await sleep(700)
s = await state()
expect('MD-29: answered with Delete the last command goes, and the picking out ends with the last command', { kept: await names(), selecting: s.selecting, checks: s.checks, multi: s.multi, empty: s.empty }, v =>
  v.kept.length === 0 && !v.selecting && v.checks === 0 && !v.multi && /还没有|No quick commands yet/.test(v.empty))
expect('MD-30: with no command left, the Record / Stop / Add buttons are back', s.buttons.map(b => b.text).join('|'), t => /录制|Record/.test(t) && /添加|Add/.test(t))
await answer(1)
await page.shot(`${shotDir}/md-02-empty.png`)

// ------------------------------------------------------------ put away in the middle of picking commands out
await page.evaluate(`(async () => { const t = ${TOOLS}; await t.addQuickCommand({ name: 'g1', command: 'echo G1', addNewLine: true }); await t.addQuickCommand({ name: 'g2', command: 'echo G2', addNewLine: true }); return true })()`)
await sleep(600)
await click(multiBtn)
await click(item('g2'))
expect('MD-31: commands added while the panel is open are listed, and one is picked out', await state(), v => v.selecting && v.selectedCount === 1 && v.picked.length === 2)
await click(closeBtn)
await page.until(`(() => { const p = ${P}; return !p || p.classList.contains('d-none') })()`, 30, 100)
await openPanel()
expect('MD-32: a panel put away in the middle of picking commands out is not in it when it comes back, and nothing was deleted', { s: await state(), kept: await names() }, v =>
  !v.s.selecting && v.s.checks === 0 && v.s.selectedCount === 0 && join(v.kept) === 'g1,g2')

// ------------------------------------------------------------ a profile's own commands and the global ones together
const lists = () => page.evaluate(`(() => { const tab = ${TAB}; const own = tab.profile.extensions?.['session-tools']?.quickCommands?.map(c => c.name) || []; return { global: ${TOOLS}.tools.quickCommands.map(c => c.name), own } })()`)
await page.evaluate(`(async () => { const tools = ${TOOLS}; const tab = ${TAB}; await tools.writeQuickCommands(tab, 'profile', [{ name: 'own1', command: 'echo OWN1', addNewLine: true }, { name: 'own2', command: 'echo OWN2', addNewLine: true }]); return true })()`)
await page.evaluate(`(() => { const tools = ${TOOLS}; window.__writes = []; const orig = tools.writeQuickCommands.bind(tools); tools.writeQuickCommands = (tab, owner, list) => { window.__writes.push(owner); return orig(tab, owner, list) }; return true })()`)
// the own commands were written from outside the app above, as a setup: the list is looked at once a
// real click has brought it up to date, as a click of the user's would
await click(multiBtn)
expect('MD-33: the panel lists the global commands and the profile\'s own', await panelNames(), ['g1', 'g2', 'own1', 'own2'])
await click(item('g2'))
await click(item('own1'))
await answer(0)
await click(deleteSelectedBtn)
await sleep(700)
expect('MD-34: picked out from both lists, they are deleted from the list each is kept in, each list written once', { lists: await lists(), shown: await panelNames(), writes: await page.evaluate('window.__writes') }, v =>
  join(v.lists.global) === 'g1' && join(v.lists.own) === 'own2' && join(v.shown) === 'g1,own2' && join(v.writes) === 'global,profile')
await answer(1)
await page.shot(`${shotDir}/md-03-after.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
