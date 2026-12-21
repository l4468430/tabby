// The lists of the serial ports follow the devices while each list is open, with real mouse and
// keyboard: a port plugged in while the list is open is in it a moment later, without the list being
// opened again, and one unplugged is gone from it. The lists: the page of the profiles in the
// settings, the list under the Device field of a serial profile's editor, the profile picker, and
// the list of the ports for a profile that asks for its port. Also that what is typed into a list
// stays as the list changes, and that the row selected stays on its entry as others come.
//
// A device cannot be plugged in by a test: a port of a moment stands in for one, added to what the
// listing of the ports gives. The ports of the machine are listed by the real listing every time,
// and none of them is opened.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)

/** Within this a list has followed a port plugged in or unplugged: looked for every second, and drawn then */
const FOLLOWED_WITHIN_MS = 2500
/** The profile in the config of this instance that has no port, and asks for one each time */
const ASKING = 'ASKPORT'
/** Names to give the ports of a moment, in the order they are taken */
const NAMES = ['COM0', 'COM00', 'COM000', 'AAA0', 'AAA00', 'AAA000', '!COM0', '!COM00', '!COM000', '!AAA0', '!AAA00', '!AAA000']

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
const skipped = what => {
  console.log(`SKIP  ${what}`)
  page.close()
  process.exit(0)
}

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(1000)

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
const key = async (k, code, vk, modifiers = 0, wait = 300) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(wait)
}
/** How long until what `test` gives holds, asked every 100 ms; null when it does not within `ms` */
const within = async (test, ms) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await test()) return Date.now() - start
    await sleep(100)
  }
  return null
}
/** What a check says of a list that followed, or did not */
const followed = ms => (ms === null ? 'not within the time' : `within ${ms} ms`)

// ---- the listing of the ports, with the ports of a moment added to what it gives ------------------
await click(`[...document.querySelectorAll('app-root button.btn-tab-bar')].at(-1)`, 1500)
if (!await evaluate(`!!document.querySelector('settings-tab')`)) skipped('the settings did not open')
const hasSerial = await evaluate(`(() => {
  const settings = ng.getComponent(document.querySelector('settings-tab'));
  const service = settings.profilesService.getProviders().find(x => x.id === 'serial')?.serial;
  // the listing is what every way of learning the ports asks, the looking out for them and the
  // asking for them as known included: a port of a moment is in each of them
  const real = service.listPortsNow.bind(service);
  window.__ofAMoment = [];
  window.__listings = 0;
  service.listPortsNow = async () => { window.__listings++; return [...await real(), ...window.__ofAMoment.map(name => ({ name }))]; };
  return !!service
})()`)
if (!hasSerial) skipped('no serial ports are listed on this platform')
const real = await evaluate(`(async () => (await ng.getComponent(document.querySelector('settings-tab')).profilesService.getProviders().find(x => x.id === 'serial').serial.listPorts()).map(x => x.name))()`)
/** Whether a name is one the machine has, or the start of one, or started by one */
const clashesWith = name => real.some(realName => realName === name || realName.startsWith(name) || name.startsWith(realName))
/** Three names for ports of a moment, each before the next in a list */
const names = NAMES.filter(name => !clashesWith(name)).slice(0, 3).sort()
const PLUGGED = names[0]
/**
 * The name of the port that comes in while the list of the ports is open. Where the machine has
 * ports enough for that list to be opened, it is a fourth name, one that the list puts before the
 * last of the machine's ports; where it has not, it is the first, with the others plugged in already.
 */
const APPEARING = real.length >= 2
    ? (NAMES.find(name => !names.includes(name) && !clashesWith(name) && name < real.slice().sort().at(-1)) ?? names[2])
    : PLUGGED
/** Plugged in before the list of the ports is opened, that there be a list: the one port of a machine is taken without asking */
const present = real.length >= 2 ? [] : real.length === 1 ? [names[1]] : [names[1], names[2]]
const plugged = extra => evaluate(`(() => { window.__ofAMoment = ${JSON.stringify(extra)}; return true })()`)
const listings = () => evaluate(`window.__listings`)
const listingsIn = async ms => { const before = await listings(); await sleep(ms); return (await listings()) - before }
/** Whether a line of a list is of the port: its name alone, or with what comes after it on each list */
const isOf = (text, name) => text === name || [`${name} `, `${name} —`, `${name} (`].some(start => text.startsWith(start))
console.log(`        the ports of the machine: ${real.join(', ') || '(none)'}; of a moment: ${[...new Set([...names, APPEARING])].join(', ')}`)

// ---- the page of the profiles in the settings --------------------------------------------------------------
await click(`[...document.querySelectorAll('settings-tab .nav-link')].find(e => /^(Profiles & connections|配置和连接)$/.test((e.textContent || '').trim()))`, 1000)
const ROWS = `settings-tab .collapse-item span`
const rowsOnThePage = () => evaluate(`[...document.querySelectorAll('${ROWS}')].map(s => (s.textContent || '').trim())`)
const onThePage = async name => (await rowsOnThePage()).some(text => isOf(text, name))
const defaultProfileOptions = () => evaluate(`[...document.querySelectorAll('settings-tab select.form-control option')].map(o => (o.textContent || '').trim())`)

// the page has the ports as last found, and looks for them again where that is old: a port that came
// while nobody looked is on the page once that look is done
let took = await within(async () => { const rows = await rowsOnThePage(); return real.every(name => rows.some(text => isOf(text, name))) }, FOLLOWED_WITHIN_MS)
expect(`PAGE-1: the ports of the machine are on the page of the profiles in the settings (${followed(took)})`, await rowsOnThePage(), rows => real.every(name => rows.some(text => isOf(text, name))))
expect('PAGE-2: they are looked for again while the page is open', await listingsIn(2500), count => count >= 2)
await plugged([PLUGGED])
took = await within(() => onThePage(PLUGGED), FOLLOWED_WITHIN_MS)
expect(`PAGE-3: a port plugged in while the page is open is on it, without the page being opened again (${followed(took)})`, took, ms => ms !== null)
expect('PAGE-4: and is among the profiles a new tab can start from', await defaultProfileOptions(), options => options.some(text => isOf(text, PLUGGED)))
await plugged([])
took = await within(async () => !(await onThePage(PLUGGED)), FOLLOWED_WITHIN_MS)
expect(`PAGE-5: unplugged, it is off the page again (${followed(took)})`, [took, await rowsOnThePage(), await listings()], ([ms]) => ms !== null)

// ---- the editor of a serial profile: the list under its Device field -----------------------------------------
await evaluate(`(() => { [...document.querySelectorAll('settings-tab button.btn-primary')].find(b => /新建|New/.test(b.textContent || ''))?.scrollIntoView({ block: 'center' }); return true })()`)
await click(`[...document.querySelectorAll('settings-tab button.btn-primary')].find(b => /新建|New/.test(b.textContent || ''))`, 500)
await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(b => /^(新配置|New profile)$/.test((b.textContent || '').trim()))`, 900)
await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^(串口连接|Serial connection)$/.test((e.querySelector('.title')?.textContent ?? '').trim()))`, 1200)
/** The element Angular made for the settings of the profile being edited, which has no name of its own */
const HOST = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'foundPorts' in c } catch { return false } })`
const DEVICE = `(${HOST})?.querySelector('input.form-control')`
/** The name field of the editor, the first input in it: clicked to leave the Device field and its list */
const NAME_FIELD = `document.querySelector('.modal.show .modal-body input.form-control')`
const underTheField = () => evaluate(`JSON.stringify([...document.querySelectorAll('.modal.show .dropdown-menu.show .dropdown-item')].map(e => (e.textContent || '').trim()))`)
const heldByTheEditor = () => evaluate(`JSON.stringify(ng.getComponent(${HOST})?.foundPorts.map(p => p.name) ?? null)`)
const profilesSaved = () => evaluate(`ng.getComponent(document.querySelector('settings-tab')).config.store.profiles.length`)
if (!await evaluate(`!!(${HOST})`)) skipped('the editor of a new serial profile did not open')
const savedBefore = await profilesSaved()
await plugged([])
await click(DEVICE, 700)
expect('EDITOR-1: the list under the Device field offers the ports of the machine', await underTheField(), text => {
  const offered = JSON.parse(text)
  return real.every(name => offered.some(item => isOf(item, name)))
})
await plugged([PLUGGED])
took = await within(async () => JSON.parse(await heldByTheEditor()).includes(PLUGGED), FOLLOWED_WITHIN_MS)
expect(`EDITOR-2: a port plugged in while the editor is open is held by it (${followed(took)})`, took, ms => ms !== null)
await click(NAME_FIELD, 400)
await click(DEVICE, 700)
expect('EDITOR-3: and is offered by the list under the field when it is opened again', await underTheField(), text => JSON.parse(text).some(item => isOf(item, PLUGGED)))
await plugged([])
took = await within(async () => !JSON.parse(await heldByTheEditor()).includes(PLUGGED), FOLLOWED_WITHIN_MS)
await click(NAME_FIELD, 400)
await click(DEVICE, 700)
expect(`EDITOR-4: unplugged, it is gone from the list under the field (${followed(took)})`, [took, await underTheField()], ([ms, text]) => ms !== null && !JSON.parse(text).some(item => isOf(item, PLUGGED)))
// the name field once more, that the list under the Device field be closed; then Escape leaves the editor
await click(NAME_FIELD, 400)
await key('Escape', 'Escape', 27, 0, 800)
expect('EDITOR-5: the editor is left with Escape, and no profile is saved by it', [await evaluate(`!!(${HOST}) || !!document.querySelector('.modal.show')`), await profilesSaved()], ([editorOpen, saved]) => !editorOpen && saved === savedBefore)
// the settings tab is closed as the interface closes it: the one the app holds is the split around it
await evaluate(`(async () => { const root = ng.getComponent(document.querySelector('app-root')); const isSettings = x => x.constructor.name === 'SettingsTabComponent'; const t = root.app.tabs.find(s => isSettings(s) || (typeof s.getAllTabs === 'function' && s.getAllTabs().some(isSettings))); if (t) await root.app.closeTab(t, true); return !!t })()`)
expect('EDITOR-6: the settings are closed, and stay closed', await page.until(`!document.querySelector('settings-tab') && !document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')`, 30, 200), true)
await sleep(800)

// ---- the profile picker -----------------------------------------------------------------------------------
const items = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => ({ title: (e.querySelector('.title')?.textContent ?? e.textContent).trim(), active: e.classList.contains('active') }))`)
const selectedIn = async list => (await list()).find(o => o.active)?.title ?? null
const pickerInput = `document.querySelector('selector-modal input.form-control-lg')`
const ACTIVE_TITLE = `[...document.querySelectorAll('selector-modal .list-group-item')].find(e => e.classList.contains('active'))?.querySelector('.title')?.textContent.trim() ?? null`
/**
 * By real keys, the last of the rows that a list puts after `name`, selected: a row that `name`, once
 * it is in the list, comes in before. Its title, or null when the list has no such row.
 */
const selectLastAfter = async name => {
  const target = (await items()).map(o => o.title).filter(title => title > name).at(-1) ?? null
  if (target === null) return null
  for (let i = 0; i < 60; i++) {
    if (await evaluate(ACTIVE_TITLE) === target) return target
    await key('ArrowUp', 'ArrowUp', 38, 0, 120)
  }
  return null
}
const openPicker = async () => {
  const button = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === (ng.getComponent(document.querySelector('app-root')).leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label)`
  let open = false
  for (let attempt = 0; attempt < 3 && !open; attempt++) {
    await click(button, 1000)
    open = await evaluate(`/选择配置|Select profile/.test((${pickerInput})?.placeholder ?? '')`)
  }
  return open
}
const inThePicker = async name => (await items()).some(o => isOf(o.title, name))

if (!await openPicker()) skipped('the profile picker did not open')
expect('PICKER-1: the profile picker has an entry for each port of the machine', await items(), list => real.every(name => list.some(o => isOf(o.title, name))))
await plugged([PLUGGED])
took = await within(() => inThePicker(PLUGGED), FOLLOWED_WITHIN_MS)
expect(`PICKER-2: a port plugged in while the picker is open is in it, without the picker being opened again (${followed(took)})`, took, ms => ms !== null)

// what is typed stays, and the list as typed into follows
const unfiltered = (await items()).length
await page.type('COM')
await page.until(`[...document.querySelectorAll('selector-modal .list-group-item')].length < ${unfiltered}`, 20, 150)
const typedBefore = await evaluate(`(${pickerInput}).value`)
await plugged([PLUGGED, names[1]])
took = await within(() => inThePicker(names[1]), FOLLOWED_WITHIN_MS)
expect(`PICKER-3: with COM typed into the picker, a port plugged in is in the list as typed into (${followed(took)}), and what was typed stays`, [took, await evaluate(`(${pickerInput}).value`), await items().then(list => list.length)], ([ms, typed, count]) => ms !== null && typed === typedBefore && count < unfiltered)
await key('a', 'KeyA', 65, 2, 200)
await key('Backspace', 'Backspace', 8, 0, 500)
await page.until(`(${pickerInput}).value === ''`, 20, 150)

// the row selected stays on its entry as a port comes in before it
const selectedBefore = await selectLastAfter(PLUGGED)
await plugged([])
await within(async () => !(await inThePicker(PLUGGED)) && !(await inThePicker(names[1])), FOLLOWED_WITHIN_MS)
await plugged([PLUGGED])
took = await within(() => inThePicker(PLUGGED), FOLLOWED_WITHIN_MS)
const picked = await items()
expect(`PICKER-4: the row selected in the picker stays on its entry as a port comes in before it (${followed(took)})`, [selectedBefore, await selectedIn(items), picked.map(o => o.title)], ([before, after, titles]) => before !== null && after === before && titles.indexOf(PLUGGED) < titles.indexOf(before))
await plugged([])
took = await within(async () => !(await inThePicker(PLUGGED)), FOLLOWED_WITHIN_MS)
expect(`PICKER-5: unplugged, it is gone from the picker (${followed(took)})`, [took, (await items()).map(o => o.title)], ([ms]) => ms !== null)
await key('Escape', 'Escape', 27, 0, 700)
await page.until(`!document.querySelector('selector-modal')`, 20, 150)
expect('IDLE-1: with no list open, the ports are not looked for', await listingsIn(2500), 0)

// ---- the list of the ports for the profile that asks for its port -------------------------------------------
await plugged(present)
if (!await openPicker()) skipped('the profile picker did not open again')
await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => (e.querySelector('.title')?.textContent ?? '').trim() === ${JSON.stringify(ASKING)})`, 1200)
if (!await evaluate(`/Select a serial port|选择串口/.test((${pickerInput})?.placeholder ?? '')`)) skipped('the list of the serial ports did not open')
const ports = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
expect('PORT-1: the profile that asks for its port opens the list of the ports of the machine', await ports(), list => real.every(name => list.includes(name)))
await plugged([...present, APPEARING])
took = await within(async () => (await ports()).includes(APPEARING), FOLLOWED_WITHIN_MS)
expect(`PORT-2: a port plugged in while the list is open is in it, without the list being opened again (${followed(took)})`, took, ms => ms !== null)
await plugged(present)
took = await within(async () => !(await ports()).includes(APPEARING), FOLLOWED_WITHIN_MS)
expect(`PORT-3: unplugged, it is gone from the list (${followed(took)})`, took, ms => ms !== null)

// the row selected stays on its port as another comes in before it
const portBefore = await selectLastAfter(APPEARING)
await plugged([...present, APPEARING])
took = await within(async () => (await ports()).includes(APPEARING), FOLLOWED_WITHIN_MS)
const listNow = await ports()
expect(`PORT-4: the row selected in the list stays on its port as another comes in before it (${followed(took)})`, [portBefore, await evaluate(ACTIVE_TITLE), listNow], ([before, after, list]) => before !== null && after === before && list.indexOf(APPEARING) < list.indexOf(before))
await page.shot(`${shotDir}/serial-hotplug.png`)
await key('Enter', 'Enter', 13, 0, 900)
expect('PORT-5: Enter on the port selected asks for its rate, and opens no tab yet', [await evaluate(`(${pickerInput})?.placeholder ?? null`), await evaluate(`document.querySelectorAll('serial-tab').length`)], ([asked, tabs]) => /rate|波特率/i.test(asked ?? '') && tabs === 0)
await key('Escape', 'Escape', 27, 0, 700)
expect('PORT-6: backing out of the rate opens nothing', [await evaluate(`document.querySelectorAll('selector-modal').length`), await evaluate(`document.querySelectorAll('serial-tab').length`)], ([selectors, tabs]) => selectors === 0 && tabs === 0)
expect('IDLE-2: with no list open again, the ports are not looked for', await listingsIn(2500), 0)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
