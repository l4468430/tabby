// A serial port on another machine, used from this one as RFC 2217 says, with real mouse and
// keyboard: a profile made for it in the editor, from the template for such ports, which a click on
// the page of the profiles opens too, and opened with two clicks from that page; typed to for real,
// with what the server answers on the screen; what is given to the server as the device's own
// output; a baud rate the server refuses, and one it takes, the title following; lines set from
// here; the server letting the client go, which ends the session without a device being waited for,
// and a key connecting again; the quick connect; a server not there, and a key trying it again.
//
// The server is e2e/rfc2217-echo-server.mjs, written from the RFC alone: this machine has no serial
// server to test against. Nothing is opened but a socket to 127.0.0.1.
import { closeTab, connect, sleep } from '../cdp-lib.mjs'
import { startRfc2217Server } from '../rfc2217-echo-server.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const CR = String.fromCharCode(13)
/** A baud rate the server is told to refuse: asked for it, it keeps the one it has */
const REFUSED_RATE = 4800
/** A baud rate for the profile, one the server takes */
const PROFILE_RATE = 9600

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
await sleep(1000)

const evaluate = expr => page.evaluate(expr)
const center = async expr => evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
const press = async (r, clickCount) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount })
}
/** Brings an element into view as a user would scroll to it, when it is out of the window: the editor of a profile is taller than the window */
const scrolledTo = expr => evaluate(`(() => { const el = ${expr}; if (!el) return false; const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) { el.scrollIntoView({ block: 'center' }) } return true })()`)
const click = async (expr, wait = 400) => {
  await scrolledTo(expr)
  await sleep(200)
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr.slice(0, 160)} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await press(r, 1)
  await sleep(wait)
}
const doubleClick = async (expr, wait = 400) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr.slice(0, 160)} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await press(r, 1)
  await press(r, 2)
  await sleep(wait)
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, modifiers = 0, text, wait = 300) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(wait)
}
/** How long until `test` gives true, asked every 100 ms; null when it does not within `ms` */
const within = async (test, ms) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await test()) return Date.now() - start
    await sleep(100)
  }
  return null
}

// the last serial tab opened
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const serialState = () => evaluate(`(() => { const t = ${TAB}; if (!t) return null; const s = t.session; return { open: !!s?.open, network: !!s?.network, port: t.profile.options.port, baudrate: s?.baudRate, shownRate: t.profile.options.baudrate, title: t.displayTitle, waiting: t.waitingForDevice, dtr: s?.dtr, rts: s?.rts, word: s?.networkPort ? (t.profile.options.password || '') : null } })()`)
/** What is on the terminal of the tab, a row each */
const rows = () => evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return []; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines })()`)
const rowHas = async text => (await rows()).some(row => row.includes(text))
const errorsShown = () => evaluate(`[...document.querySelectorAll('.toast-error, .toast-danger')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`)
const toolbarButton = label => `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')].find(b => /${label}/.test(b.textContent))`
const toolbarText = () => evaluate(`([...document.querySelectorAll('serial-tab terminal-toolbar')].at(-1)?.textContent || '').replace(/\\s+/g, ' ')`)
const selectorTexts = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`)
const selectorTitles = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
const closeLastTab = async () => {
  const title = await evaluate(`(${TAB})?.displayTitle ?? null`)
  if (title === null) {
    throw new Error('no serial tab to close')
  }
  await closeTab(page, title)
  await sleep(400)
}
const openProfilePicker = async () => {
  const button = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === (ng.getComponent(document.querySelector('app-root')).leftToolbarButtons || []).find(b => /配置|Profiles|connections/i.test(b.label || ''))?.label)`
  let open = false
  for (let attempt = 0; attempt < 3 && !open; attempt++) {
    await click(button, 1000)
    open = await evaluate(`/选择配置|Select profile/.test((document.querySelector('selector-modal input.form-control-lg')?.placeholder) ?? '')`)
  }
  if (!open) throw new Error('the profile picker did not open')
}
/** Opens a tab by the quick connect of the serial plugin, for what is typed into the profile picker for real */
const quickConnect = async query => {
  const before = await evaluate(`document.querySelectorAll('serial-tab').length`)
  await openProfilePicker()
  await page.type(query)
  await sleep(700)
  const offered = await selectorTexts()
  const index = offered.findIndex(text => /快速连接|Quick connect|连接到|Connect to/.test(text) && /\(SERIAL\)/.test(text))
  if (index < 0) throw new Error(`the serial quick connect is not offered for ${query}: ${offered.join(' | ')}`)
  await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 800)
  const opened = await within(() => evaluate(`document.querySelectorAll('serial-tab').length > ${before}`), 5000)
  return { offered, opened: opened !== null }
}

const server = await startRfc2217Server({ refuseRate: REFUSED_RATE })
const address = `127.0.0.1:${server.port}`
const PREFIX = 'rfc2217://'
/** The commands the server was given, each as its number and its argument in hex */
const commands = () => server.seen.commands.map(c => [c.command, c.argument.toString('hex')])
const askedRate = () => server.seen.commands.filter(c => c.command === 1).map(c => c.argument.readUInt32BE(0))
const sessionOpen = () => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`)

// ---- the editor: a profile for a port on another machine, made from the template for them ---------------
await click(`[...document.querySelectorAll('app-root button.btn-tab-bar')].find(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`, 1200)
if (!await evaluate(`!!document.querySelector('settings-tab')`)) throw new Error('the settings did not open')
await click(`[...document.querySelectorAll('settings-tab .nav-link')].find(e => /^(Profiles & connections|配置和连接)$/.test((e.textContent || '').trim()))`, 800)
await click(`[...document.querySelectorAll('settings-tab button.btn-primary')].find(b => /新建|New/.test(b.textContent || ''))`, 500)
await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(b => /^(新配置|New profile)$/.test((b.textContent || '').trim()))`, 900)
await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
expect('NET-1: the list of the templates has one for a port on another machine', await selectorTitles(), list => list.some(text => /^(网络串口|Network serial)$/.test(text)))
await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^(网络串口|Network serial)$/.test((e.querySelector('.title')?.textContent ?? '').trim()))`, 1200)
/** The element Angular made for the editor of the serial profile, which has no name of its own */
const HOST = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'foundPorts' in c } catch { return false } })`
if (!await evaluate(`!!(${HOST})`)) throw new Error('the editor of the profile did not open')
const HOST_FIELD = `(${HOST})?.querySelector('input[placeholder="192.168.1.10"]')`
const PORT_FIELD = `(${HOST})?.querySelector('input[placeholder="2217"]')`
const WORD_FIELD = `(${HOST})?.querySelector('input[type="password"]')`
const BAUD_FIELD = `(${HOST})?.querySelector('input[type="number"][placeholder="每次都询问"], input[type="number"][placeholder="Ask every time"]')`
const NAME_FIELD = `document.querySelector('.modal.show .modal-body input.form-control')`
const editorPort = () => evaluate(`ng.getComponent(${HOST})?.profile.options.port ?? null`)
const editorHolds = () => evaluate(`(() => { const p = ng.getComponent(${HOST})?.profile; return p ? { port: p.options.port, baudrate: p.options.baudrate, password: p.options.password } : null })()`)

expect('NET-2: the editor says the connection is to a port on another machine, and has the address asked for where the device was', await evaluate(`(() => { const h = ${HOST}; const q = s => !!h?.querySelector(s); return { kind: h?.querySelector('select.form-control')?.value, deviceField: q('input[type="text"][placeholder="每次都询问"], input[type="text"][placeholder="Ask every time"]'), host: q('input[placeholder="192.168.1.10"]'), port: q('input[placeholder="2217"]'), word: q('input[type="password"]'), baud: q('input[type="number"][placeholder="每次都询问"], input[type="number"][placeholder="Ask every time"]') } })()`), r => r.kind === 'network' && !r.deviceField && r.host && r.port && r.word && r.baud)

await click(HOST_FIELD, 300)
await typeText('127.0.0.1')
await click(PORT_FIELD, 300)
await typeText(String(server.port))
await click(WORD_FIELD, 300)
await typeText('open')
await click(BAUD_FIELD, 300)
await typeText(String(PROFILE_RATE))
await sleep(600)
// the list under the baud rate field is left by the name field taking the focus
await click(NAME_FIELD, 500)
expect('NET-3: what was typed is the address of the profile, its word and its rate', await editorHolds(), h => h.port === `${PREFIX}${address}` && h.password === 'open' && Number(h.baudrate) === PROFILE_RATE)

// ---- the kind of connection, changed by keys on its list: the device in place of the address, which is had back --------------
/** What the editor shows: which kind of connection, whether it asks for a device or an address, and whether it has the block of sharing */
const editorShape = () => evaluate(`(() => { const h = ${HOST}; const q = s => !!h?.querySelector(s); return { kind: h?.querySelector('select.form-control')?.value, deviceField: q('input[type="text"][placeholder="每次都询问"], input[type="text"][placeholder="Ask every time"]'), host: q('input[placeholder="192.168.1.10"]'), sharing: [...(h?.querySelectorAll('.form-line .title') ?? [])].some(t => /共享到网络|Share on the network/.test(t.textContent || '')) } })()`)
await evaluate(`(() => { ${HOST}.querySelector('select.form-control').focus(); return true })()`)
await key('ArrowUp', 'ArrowUp', 38, 0, undefined, 600)
expect('NET-3b: choosing a port of this machine has the device asked for where the address was, and the block of sharing; the address is put aside', [await editorShape(), await editorHolds()], ([shape, holds]) => shape.kind === 'local' && shape.deviceField && !shape.host && shape.sharing && holds.port === '')
await key('ArrowDown', 'ArrowDown', 40, 0, undefined, 600)
expect('NET-3c: choosing another machine again has the address had back as it was typed, with its word', [await editorShape(), await editorHolds()], ([shape, holds]) => shape.kind === 'network' && !shape.deviceField && shape.host && !shape.sharing && holds.port === `${PREFIX}${address}` && holds.password === 'open' && Number(holds.baudrate) === PROFILE_RATE)
await click(NAME_FIELD, 300)
await page.shot(`${shotDir}/serial-network-01-editor.png`)
await click(`[...document.querySelectorAll('.modal.show button.btn-primary')].find(b => /保存|Save/.test(b.textContent || ''))`, 1200)
await page.until(`!document.querySelector('.modal.show')`, 20, 150)

// ---- the page of the profiles: the profile is there, named after its address ---------------------------------
const ROWS = `settings-tab .tab-content > .tab-pane.active .collapse-item`
const profileRow = `[...document.querySelectorAll('${ROWS}')].find(e => (e.querySelector('span.no-wrap')?.textContent || '').trim() === ${JSON.stringify(`${address} @ ${PROFILE_RATE}`)})`
const savedNow = await evaluate(`(() => { const settings = ng.getComponent(document.querySelector('settings-tab')); return { editorOpen: !!document.querySelector('.modal.show'), profiles: settings.config.store.profiles.filter(p => p.type === 'serial').map(p => ({ name: p.name, port: p.options?.port, baudrate: p.options?.baudrate, password: p.options?.password, share: p.options?.share?.enabled })), rows: [...document.querySelectorAll('${ROWS} span.no-wrap')].map(s => (s.textContent || '').trim()).filter(t => /\\d+\\.\\d+|rfc2217/.test(t)) } })()`)
expect('NET-4: the profile is saved on the page, named after its address and rate', savedNow, r => r.editorOpen === false && r.profiles.some(p => p.name === `${address} @ ${PROFILE_RATE}`) && r.rows.includes(`${address} @ ${PROFILE_RATE}`))
expect('NET-5: and what it keeps is the address, the rate and the word; nothing of sharing is kept, as none is set for a port on another machine', savedNow.profiles.find(p => p.name === `${address} @ ${PROFILE_RATE}`) ?? null, p => p !== null && p.port === `${PREFIX}${address}` && Number(p.baudrate) === PROFILE_RATE && p.password === 'open' && p.share !== true)

// ---- the template of such ports, clicked on the page: the editor of a new profile made from it -----------------
const templateRow = `[...document.querySelectorAll('${ROWS}')].find(e => /^(网络串口|Network serial)$/.test((e.querySelector('span.no-wrap')?.textContent || '').trim()))`
/** What the editor open shows: the kind of connection, and what the profile has */
const editorNow = () => evaluate(`(() => { const h = ${HOST}; if (!h || !document.querySelector('.modal.show')) return null; const p = ng.getComponent(h).profile; return { kind: h.querySelector('select.form-control')?.value, host: !!h.querySelector('input[placeholder="192.168.1.10"]'), name: document.querySelector('.modal.show .modal-body input.form-control')?.value ?? null, id: p.id ?? null, address: p.options.port } })()`)
const serialProfilesSaved = () => evaluate(`ng.getComponent(document.querySelector('settings-tab')).config.store.profiles.filter(p => p.type === 'serial').length`)
const savedBefore = await serialProfilesSaved()
await click(templateRow, 150)
expect('NET-5b: a click on the template does not open the editor at once: it is held back for a second click, as for a saved profile', await evaluate(`!!document.querySelector('.modal.show')`), false)
await page.until(`!!document.querySelector('.modal.show')`, 20, 150)
expect('NET-5c: after the moment the editor opens, on a new profile for a port on another machine, with its address asked for', await editorNow(), e => e !== null && e.kind === 'network' && e.host === true && e.name === '' && !e.id)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('.modal.show')`, 20, 150)
expect('NET-5d: Escape closes it, and nothing is saved', [await serialProfilesSaved(), await evaluate(`document.querySelectorAll('serial-tab').length`)], ([saved, tabs]) => saved === savedBefore && tabs === 0)
// two clicks: no connection comes of a template, and the editor opens once all the same
await doubleClick(templateRow, 250)
expect('NET-5e: two clicks on the template open no connection, and no editor at once', [await evaluate(`document.querySelectorAll('serial-tab').length`), await evaluate(`!!document.querySelector('.modal.show')`)], ([tabs, editor]) => tabs === 0 && editor === false)
await page.until(`!!document.querySelector('.modal.show')`, 20, 150)
expect('NET-5f: and the editor opens, as on one click', [await editorNow(), await evaluate(`document.querySelectorAll('.modal.show').length`)], ([e, editors]) => e !== null && e.kind === 'network' && editors === 1)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('.modal.show')`, 20, 150)

// ---- opened with two clicks on its row --------------------------------------------------------------
await doubleClick(profileRow, 1500)
const cameUp = await within(sessionOpen, 15000)
expect(`NET-6: two clicks on the row open a serial tab for the port on another machine (${cameUp === null ? 'not within the time' : `within ${cameUp} ms`})`, [cameUp, await serialState()], ([ms, state]) => ms !== null && state.open && state.network && state.port === `${PREFIX}${address}` && state.baudrate === PROFILE_RATE && state.waiting === false)
expect('NET-7: the tab is named after the address and the rate, without what tells the address apart', (await serialState()).title, `${address} @ ${PROFILE_RATE}`)
expect('NET-8: the toolbar names the port by its address', await toolbarText(), text => text.includes(address) && text.includes(`(${PROFILE_RATE})`))
expect('NET-9: nothing of sharing is offered for a port that is another machine\'s', await evaluate(`!!(${toolbarButton('共享|Share')})`), false)
expect('NET-10: the server had one client, asked for the rate', [server.seen.connections, askedRate()], ([count, rates]) => count === 1 && rates.includes(PROFILE_RATE))
expect('NET-11: and nothing was complained of', await errorsShown(), list => list.length === 0)
await page.shot(`${shotDir}/serial-network-02-open.png`)

// ---- typed for real: it reaches the server, and what it answers is on the screen -------------------------
// what the tab is given to send, and from where, for the check below to tell by when it is not what was typed
const fed = () => evaluate(`(() => { const s = ${TAB}.session; if (!window.__fed) { window.__fed = []; const real = s.feedFromTerminal.bind(s); s.feedFromTerminal = d => { window.__fed.push([Buffer.from(d).toString('latin1'), (new Error().stack || '').split('\\n').slice(2, 5).map(x => x.trim().slice(0, 70)).join(' < ')]); return real(d) } } return true })()`)
await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
await fed()
await typeText('ping')
await key('Enter', 'Enter', 13, 0, CR)
let took = await within(async () => server.seen.lines.includes('ping'), 4000)
expect(`NET-12: what is typed for real reaches the server as it was typed (${took === null ? 'not within the time' : `within ${took} ms`})`, [server.seen.lines, server.seen.written, await evaluate(`window.__fed ?? null`)], ([lines, written]) => lines.includes('ping'))
took = await within(() => rowHas('you said: ping'), 4000)
expect(`NET-13: what the server answers is on the terminal (${took === null ? 'not within the time' : `within ${took} ms`})`, await rows(), list => list.some(row => row.includes('you said: ping')))
// the profile has a word, and this server did not ask for one, as only the sharing of this app does
expect('NET-13b: a word the server did not ask for is not sent: the terminal says so, and the server had nothing of it', [await rows(), server.seen.written, server.seen.lines], ([list, written, lines]) => list.some(row => /没有要求口令|did not ask for the word/.test(row)) && !written.includes('TABBY-SHARE') && !lines.some(line => line.startsWith('TABBY-SHARE')))
await server.fromControlPort('FROM-CONTROL-PORT\r\n')
took = await within(() => rowHas('FROM-CONTROL-PORT'), 4000)
expect(`NET-14: what the server gives as the device's own output is on the terminal (${took === null ? 'not within the time' : `within ${took} ms`})`, await rows(), list => list.some(row => row.includes('FROM-CONTROL-PORT')))
await page.shot(`${shotDir}/serial-network-03-echo.png`)

// ---- the baud rate: refused by the server, then taken ---------------------------------------------------
/** Changes the rate from the toolbar, as the user does; the complaints shown are those new since the change began */
const changeTo = async text => {
  const before = new Set(await errorsShown())
  await click(toolbarButton('更改波特率|Change baud rate'), 500)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await typeText(text)
  await sleep(400)
  await key('Enter', 'Enter', 13, 0, CR)
  await sleep(1200)
  return { state: await serialState(), errors: (await errorsShown()).filter(text => !before.has(text)) }
}
const refused = await changeTo(String(REFUSED_RATE))
expect('NET-15: a rate the server refuses is not taken: the port stays open at its rate, and the server\'s word is shown', refused, r => r.state.open && r.state.baudrate === PROFILE_RATE && r.errors.some(text => /服务器把波特率保持在 9600|kept the baud rate at 9600/.test(text)))
expect('NET-16: and it was asked of the server, which said no', [askedRate(), server.seen.refused], ([rates, times]) => rates.includes(REFUSED_RATE) && times === 1)
await page.shot(`${shotDir}/serial-network-04-rate-refused.png`)
const taken = await changeTo('19200')
expect('NET-17: a rate the server takes is applied: the port stays open, and the tab is named after the new rate', taken, r => r.state.open && r.state.baudrate === 19200 && r.state.title === `${address} @ 19200` && r.errors.length === 0)
expect('NET-18: the server was asked for it, and has it now', askedRate(), rates => rates.at(-1) === 19200)

// ---- the lines, set from here, asked of the server ---------------------------------------------------------
const lit = async label => evaluate(`(${toolbarButton(label)})?.classList.contains('btn-info')`)
const dtrBefore = await lit('DTR')
await click(toolbarButton('DTR'), 700)
expect('NET-19: the DTR button, clicked, lowers the line at the server: it is asked, and the button says so', [dtrBefore, await commands(), await serialState(), await lit('DTR')], ([before, list, state, after]) => before === true && list.some(([command, hex]) => command === 5 && hex === '09') && state.dtr === false && after === false)
await click(toolbarButton('RTS'), 700)
expect('NET-20: the RTS button, clicked, lowers the line at the server', [await commands(), await serialState()], ([list, state]) => list.some(([command, hex]) => command === 5 && hex === '0b') && state.rts === false)

// ---- the server lets its client go: the session ends, and no device is waited for --------------------------
server.dropClients()
took = await within(async () => !(await sessionOpen()), 6000)
expect(`NET-21: the server letting the client go ends the session (${took === null ? 'not within the time' : `within ${took} ms`})`, [took, await serialState()], ([ms, state]) => ms !== null && state.open === false)
expect('NET-22: the tab does not wait for a device, there being none on this machine to wait for', await serialState(), state => state.waiting === false)
expect('NET-23: the terminal says that the server closed the connection', await rows(), list => list.some(row => /关闭了连接|closed the connection/.test(row)))
await page.shot(`${shotDir}/serial-network-05-closed.png`)

// ---- and offers to connect again on any key, as the tab of an SSH host does: a key connects again ----------------
expect('NET-23b: and says that any key connects again', await rows(), list => list.some(row => /按任意键重新连接|Press any key to reconnect/.test(row)))
await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
await typeText('k')
took = await within(sessionOpen, 10000)
expect(`NET-23c: a key typed for real connects the port again (${took === null ? 'not within the time' : `within ${took} ms`})`, [await serialState(), server.seen.connections], ([state, count]) => state.open === true && state.network === true && count === 2)
await closeLastTab()

// ---- the quick connect: an address typed into the profile picker ------------------------------------------
const QUERY = `${PREFIX}${address}@9600`
const quick = await quickConnect(QUERY)
expect('NET-24: the profile picker offers the quick connect of the serial plugin, with the address typed into it', quick.offered, list => list.some(text => /快速连接|Quick connect|连接到|Connect to/.test(text) && /\(SERIAL\)/.test(text) && text.includes(QUERY)))
took = quick.opened ? await within(sessionOpen, 10000) : null
expect(`NET-25: it opens the port on another machine (${took === null ? 'not within the time' : `within ${took} ms`})`, [quick.opened, await serialState(), server.seen.connections], ([opened, state, count]) => opened && state.open && state.port === `${PREFIX}${address}` && state.baudrate === 9600 && state.title === `${address} @ 9600` && count === 3)
await closeLastTab()

// ---- a server that is not there ---------------------------------------------------------------------------
// a port nothing listens on: one a server of a moment had, and let go of
const gone = await startRfc2217Server()
const deadPort = gone.port
await gone.close()
const nowhere = await quickConnect(`${PREFIX}127.0.0.1:${deadPort}`)
took = nowhere.opened ? await within(async () => !(await sessionOpen()), 6000) : null
expect(`NET-26: a server not there: the session is not open (${took === null ? 'not within the time' : `within ${took} ms`})`, [nowhere.opened, await serialState()], ([opened, state]) => opened && state.open === false)
expect('NET-27: the tab says that the connection was refused, and does not wait for a device', [await rows(), await serialState()], ([list, state]) => list.some(row => /拒绝了连接|refused the connection/.test(row)) && state.waiting === false)
await page.shot(`${shotDir}/serial-network-06-refused.png`)

// ---- and any key tries the connection again ----------------------------------------------------------------
const refusedRows = async () => (await rows()).filter(row => /拒绝了连接|refused the connection/.test(row)).length
expect('NET-28: and says that any key connects again', await rows(), list => list.some(row => /按任意键重新连接|Press any key to reconnect/.test(row)))
await click(`[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`, 300)
await typeText('r')
took = await within(async () => (await refusedRows()) >= 2, 8000)
expect(`NET-29: a key typed for real tries the connection again: it is refused once more, and the key connects again after that (${took === null ? 'not within the time' : `within ${took} ms`})`, [await serialState(), await refusedRows(), await rows()], ([state, count, list]) => state.open === false && count >= 2 && list.some(row => /按任意键重新连接|Press any key to reconnect/.test(row)))

await server.close()
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
