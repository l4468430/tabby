// Real mouse check of the profile list of the settings: one click on a profile opens its editor after
// a moment, two clicks open its connection instead, the play button clicked twice opens it once, one
// click on a template opens the editor of a new profile made from it, and no editor opens after the
// settings are closed.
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
await sleep(1200)

const S = `document.querySelector('settings-tab')`
const ROW = `[...document.querySelectorAll('settings-tab .tab-content > .tab-pane.active .collapse-item')].find(r => r.querySelector('span.no-wrap')?.textContent.trim() === 'E2E-Local')`
const PLAY = `${ROW}?.querySelector('button .fa-play')?.closest('button')`
const center = expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
const evaluate = expr => page.evaluate(expr)
const press = async (r, clickCount = 1) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount })
}
const mouse = async (r, clickCount = 1) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await press(r, clickCount)
}
const click = async (expr, wait = 350) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await mouse(r)
  await sleep(wait)
  return r
}
const key = async (k, code, vk) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(350)
}
const state = () => page.evaluate(`(() => {
  const root = ng.getComponent(document.querySelector('app-root'));
  return {
    tabs: root.app.tabs.length,
    names: root.app.tabs.map(t => { let name = t.profile?.name ?? null; try { name ??= t.getFocusedTab?.()?.profile?.name ?? null } catch { /* not a split tab */ } return (name ?? t.constructor.name.replace('Component', '')) + (t === root.app.activeTab ? '*' : '') }),
    settings: !!document.querySelector('settings-tab'),
    shown: document.querySelector('settings-tab') ? ng.getComponent(document.querySelector('settings-tab')).shownPageId : null,
    editor: !!document.querySelector('ngb-modal-window'),
    editorName: document.querySelector('ngb-modal-window input[type="text"]')?.value ?? null,
  };
})()`)

// ------------------------------------------------------------ the page of the profiles
const gearIdx = await page.evaluate(`[...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`)
await click(`document.querySelectorAll('button.btn-tab-bar')[${gearIdx}]`, 1200)
await page.until(`!!document.querySelector('settings-tab')`, 30, 150)
await sleep(500)
const profilesLink = `[...document.querySelectorAll('settings-tab ul.nav-pills a.nav-link')].find(a => /配置和连接|Profiles/.test(a.textContent))`
await click(profilesLink, 900)
let s = await state()
expect('PC-1: the page of the profiles lists the saved profile', { shown: s.shown, row: !!(await center(ROW)) }, v => v.shown === 'profiles' && v.row)
await page.shot(`${shotDir}/pc-01-profiles.png`)

// ------------------------------------------------------------ one click: the editor, after a moment
const row = await center(ROW)
await press(row)
await sleep(150)
expect('PC-2: one click does not open the editor at once: it is held back for a second click', (await state()).editor, false)
await page.until(`!!document.querySelector('ngb-modal-window')`, 20, 100)
s = await state()
expect('PC-3: with no second click, the editor opens after the moment, on that profile', s, v => v.editor && v.editorName === 'E2E-Local' && v.tabs === 2)
await page.shot(`${shotDir}/pc-02-editor.png`)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('ngb-modal-window')`, 20, 100)
expect('PC-4: Escape closes the editor, and nothing else opened', await state(), v => !v.editor && v.tabs === 2)

// ------------------------------------------------------------ two clicks: the connection, and no editor
await mouse(row, 1)
await sleep(60)
await press(row, 2)
await sleep(200)
expect('PC-5: a second click in time keeps the editor from opening', (await state()).editor, false)
await sleep(1200)
s = await state()
console.log('        after two clicks:', JSON.stringify(s))
expect('PC-6: two clicks open the connection of the profile once, in a tab of its own that comes to the front', s, v => !v.editor && v.tabs === 3 && v.names.filter(n => n.startsWith('E2E-Local')).length === 1 && v.names[2] === 'E2E-Local*')
await page.shot(`${shotDir}/pc-03-opened.png`)

// ------------------------------------------------------------ the play button, clicked twice as fast
const settingsHeader = `[...document.querySelectorAll('tab-header')].find(h => /设置|Settings/.test(h.textContent))`
await click(settingsHeader, 800)
expect('PC-7: the settings are back in front', await state(), v => v.settings && v.shown === 'profiles')
const tabsBefore = (await state()).tabs
const play = await center(PLAY)
if (!play || !play.w) throw new Error('the play button of the profile is not on the page')
await mouse(play, 1)
await sleep(60)
await press(play, 2)
await sleep(1300)
s = await state()
expect('PC-8: the play button, clicked twice as fast, opens the connection once', { before: tabsBefore, after: s.tabs, editor: s.editor }, v => v.after === v.before + 1 && !v.editor)

// ------------------------------------------------------------ one click on a template: the editor of a new profile made from it
const TEMPLATE = `[...document.querySelectorAll('settings-tab .tab-content > .tab-pane.active .collapse-item')].find(r => /^(串口连接|Serial connection)$/.test((r.querySelector('span.no-wrap')?.textContent || '').trim()))`
await click(settingsHeader, 800)
const beforeTemplate = await state()
const template = await center(TEMPLATE)
if (!template || !template.w) throw new Error('the template of the serial connection is not on the page')
/** The element Angular made for the editor of the serial profile, which has no name of its own */
const SERIAL_EDITOR = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'foundPorts' in c } catch { return false } })`
await press(template)
await sleep(150)
expect('PC-9: one click on a template does not open the editor at once either', (await state()).editor, false)
await page.until(`!!document.querySelector('ngb-modal-window')`, 20, 100)
s = await state()
expect('PC-10: it opens after the moment, on a new profile made from the template: the editor of a serial profile, with nothing in its name, and nothing opened', { ...s, serialEditor: await evaluate(`!!(${SERIAL_EDITOR})`), kind: await evaluate(`(${SERIAL_EDITOR})?.querySelector('select.form-control')?.value ?? null`) }, v => v.editor && v.editorName === '' && v.serialEditor && v.kind === 'local' && v.tabs === beforeTemplate.tabs && v.names.join() === beforeTemplate.names.join())
await page.shot(`${shotDir}/pc-04-template.png`)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('ngb-modal-window')`, 20, 100)

// two clicks on it: no connection comes of a template, and the editor opens once all the same
await mouse(template, 1)
await sleep(60)
await press(template, 2)
await sleep(250)
expect('PC-11: two clicks on a template open no editor at once', (await state()).editor, false)
s = await state()
expect('PC-12: and no connection', s, v => v.tabs === beforeTemplate.tabs && v.names.join() === beforeTemplate.names.join())
await page.until(`!!document.querySelector('ngb-modal-window')`, 20, 100)
expect('PC-13: and the editor opens, once', await page.evaluate(`document.querySelectorAll('ngb-modal-window').length`), 1)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('ngb-modal-window')`, 20, 100)

// ------------------------------------------------------------ the settings closed while an editor is in store
await click(settingsHeader, 800)
await press(await center(ROW))
await sleep(120)
const closeButton = `[...(${settingsHeader}).querySelectorAll('button')].find(b => b.textContent.trim() === '\\u00d7')`
await click(closeButton, 400)
expect('PC-14: the settings were closed while the editor of that click was still in store', await page.evaluate(`!document.querySelector('settings-tab')`), true)
await sleep(1200)
expect('PC-15: and no editor opens behind their back', await page.evaluate(`!!document.querySelector('ngb-modal-window')`), false)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
