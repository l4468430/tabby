// A serial port of this machine shared over the network, as RFC 2217 says, with real mouse and
// keyboard, to a second instance of the app: this suite starts that instance itself (in it
// e2e/suites/serial-share-peer.e2e.mjs runs), each in a profile of its own, and the two talk
// through files in a folder both read. The port listens on 127.0.0.1 only.
//
// From the toolbar (TABBY_TEST_SHARE_RUN=1): the port is not shared until Share is clicked and a
// place to listen chosen; then the terminal has the focus back, and what is typed here reaches the
// port with no client attached; what is typed in the other instance really reaches this port (seen
// by wraps put on the port's own write, update and set), what is given to the port to say is on the
// other side's terminal, a rate and a line changed there are really set here, a second client is
// turned away, and closing the tab ends the other side's session.
//
// From the profile, with a word (TABBY_TEST_SHARE_RUN=2): the port is shared as soon as it is open;
// a client without the word or with a wrong one is turned away and told so, one with it is served;
// Stop sharing ends it and closes the port, and leaves the terminal with the focus.
//
// The port is a real COM port of this machine, opened once: TABBY_TEST_SERIAL_SKIP names those not
// to be opened. Nothing is wired to such a port in a test, so what the device says is given to the
// port by the suite (pushed into what it has read), which is not a device's doing.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTab, connect, sleep } from '../cdp-lib.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const [debugPort, shotDir] = process.argv.slice(2)
const page = await connect(debugPort)
const RUN = Number(process.env.TABBY_TEST_SHARE_RUN || 1)
/** Where the port is shared; TABBY_TEST_SHARE_PORT moves it, should another program have it */
const SHARE_PORT = Number(process.env.TABBY_TEST_SHARE_PORT || 18597)
/** The debug port of the second instance: TABBY_TEST_PEER_PORT, or this one's number and 500 more */
const peerPort = Number(process.env.TABBY_TEST_PEER_PORT || Number(debugPort) + 500)
const mailbox = join(shotDir, 'mailbox')
const CR = String.fromCharCode(13)
/** The COM port opened by the profile that shares with a word: one every machine with serial ports has */
const WORD_PORT = 'COM1'
const WORD = 'sesame'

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
const key = async (k, code, vk, modifiers = 0, text, wait = 300) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(wait)
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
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
const put = (name, text = '') => writeFileSync(join(mailbox, name), String(text))
const waitFor = async (name, ms = 90000) => {
  const file = join(mailbox, name)
  const took = await within(() => existsSync(file), ms)
  return took === null ? null : readFileSync(file, 'utf8')
}
/** Whether nothing listens on a port of this machine: a connection to it is refused */
const refused = port => new Promise(resolvePromise => {
  const socket = createConnection({ port, host: '127.0.0.1' })
  socket.on('connect', () => { socket.destroy(); resolvePromise(false) })
  socket.on('error', () => resolvePromise(true))
})
/** Connects to a port as a client that speaks nothing, as a second client while one is attached: whether it was let in, and how soon it was closed */
const secondClient = port => new Promise(resolvePromise => {
  const socket = createConnection({ port, host: '127.0.0.1' })
  const started = Date.now()
  let accepted = false
  socket.on('connect', () => { accepted = true })
  socket.on('data', () => undefined)
  socket.on('error', () => undefined)
  socket.on('close', () => { clearTimeout(timer); resolvePromise({ accepted, closedAfterMs: Date.now() - started }) })
  const timer = setTimeout(() => { socket.destroy(); resolvePromise({ accepted, closedAfterMs: null }) }, 6000)
})

// the last serial tab opened
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const serialState = () => evaluate(`(() => { const t = ${TAB}; if (!t) return null; const s = t.session; return { open: !!s?.open, network: !!s?.network, sharing: !!s?.sharing, shareAddress: s?.shareAddress ?? null, shareClient: s?.shareClient ?? null, port: s?.serial?.path ?? null, baudrate: s?.baudRate, title: t.displayTitle, waiting: t.waitingForDevice, dtr: s?.dtr } })()`)
const rows = () => evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return []; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines })()`)
const toolbarButton = label => `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')].find(b => /^${label}$/.test(b.textContent.trim()))`
const toolbarText = () => evaluate(`([...document.querySelectorAll('serial-tab terminal-toolbar')].at(-1)?.textContent || '').replace(/\\s+/g, ' ')`)
const selectorTitles = () => evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
/** Closes the last serial tab from its header, as a user does */
const closeLastTab = async () => {
  const title = await evaluate(`(${TAB})?.displayTitle ?? null`)
  if (title === null) {
    throw new Error('no serial tab to close')
  }
  await closeTab(page, title)
  await sleep(500)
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
  const titles = await selectorTitles()
  const index = titles.indexOf(name)
  if (index < 0) throw new Error(`${name} is not in the list: ${titles.join(' | ')}`)
  await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 800)
}
/** The light by the sharing told of in the toolbar: green with a client, amber without */
const sharingLight = () => evaluate(`(() => { const span = [...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar span')].find(s => /共享中 ·|Shared at /.test(s.textContent)); if (!span) return null; return { green: !!span.querySelector('i.text-success'), amber: !!span.querySelector('i.text-warning') } })()`)
/** Whether a row of the tab's terminal has `text` in it */
const rowHas = async text => (await rows()).some(row => row.includes(text))
/**
 * Puts wraps on the port's own write, update and set, which go on to the port as they did: what
 * comes to the port from the other instance is seen at the port, after all that stands between.
 */
const watchThePort = () => evaluate(`(() => { const s = ${TAB}.session.serial; window.__seen = { written: [], updated: [], set: [] }; const text = d => Buffer.isBuffer(d) ? d.toString('latin1') : typeof d === 'string' ? d : Array.isArray(d) ? d.map(text).join('') : String(d); const wrap = (name, seen, keep) => { const real = s[name].bind(s); s[name] = (...args) => { seen.push(keep(args[0])); return real(...args) } }; wrap('write', window.__seen.written, text); wrap('update', window.__seen.updated, x => ({ ...x })); wrap('set', window.__seen.set, x => ({ ...x })); return { path: s.path, open: s.isOpen } })()`)
const seen = () => evaluate(`window.__seen ? { ...window.__seen } : null`)
/** What the port has had, since the wraps were put */
const seenText = async () => (await seen())?.written.join('') ?? ''

rmSync(mailbox, { recursive: true, force: true })
mkdirSync(mailbox, { recursive: true })
// the second instance: its own profile and pictures, next to this instance's
const peerProfile = resolve(shotDir, '..', '..', 'profiles', `${basename(shotDir)}-peer`)
const peerShots = resolve(shotDir + '-peer')
const peerConfig = RUN === 2 ? [
    'profiles:',
    '  - id: peer-wrong',
    '    type: serial',
    '    name: PEER-WRONG',
    "    group: ''",
    '    options:',
    `      port: "rfc2217://127.0.0.1:${SHARE_PORT}"`,
    '      baudrate: 115200',
    "      password: 'letmein'",
    '  - id: peer-right',
    '    type: serial',
    '    name: PEER-RIGHT',
    "    group: ''",
    '    options:',
    `      port: "rfc2217://127.0.0.1:${SHARE_PORT}"`,
    '      baudrate: 115200',
    `      password: '${WORD}'`,
].join('\n') : ''
/** Started when the port is about to be shared: until then the other side has nothing to connect to */
let peer = null
let peerDone = null
const startTheOther = () => {
  peerDone = new Promise(resolvePromise => {
    peer = spawn(process.execPath, [join(REPO, 'e2e', 'run.mjs'), String(peerPort), peerProfile, peerShots, join(REPO, 'e2e', 'suites', 'serial-share-peer.e2e.mjs')], {
      cwd: REPO,
      stdio: 'inherit',
      env: { ...process.env, TABBY_TEST_CONFIG: peerConfig, TABBY_TEST_SHARE_RUN: String(RUN), TABBY_TEST_SHARE_PORT: String(SHARE_PORT), TABBY_TEST_MAILBOX: mailbox },
    })
    peer.once('error', () => resolvePromise(-1))
    peer.once('exit', code => resolvePromise(code ?? -1))
  })
  return peerDone
}
/** Ends the second instance should it still be there: asked as a browser to, as e2e/run.mjs does, then made to */
const endTheOther = async () => {
  if (!peer || peer.exitCode !== null || peer.signalCode !== null) {
    return
  }
  try {
    const version = await fetch(`http://127.0.0.1:${peerPort}/json/version`, { signal: AbortSignal.timeout(2000) }).then(r => r.json())
    const ws = new WebSocket(version.webSocketDebuggerUrl)
    await new Promise(resolvePromise => { ws.addEventListener('open', resolvePromise, { once: true }); setTimeout(resolvePromise, 1000) })
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }))
    await sleep(800)
    ws.close()
  } catch { /* nothing there to ask */ }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(peer.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try { peer.kill('SIGKILL') } catch { /* gone */ }
  }
}

try {
  if (RUN === 2) {
    // ==== from the profile, with a word ==============================================================================
    await openProfilePicker()
    await pickInList('SHARE-WORD')
    let opened = await within(() => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`), 15000)
    if (opened === null) {
      skipped(`${WORD_PORT} could not be opened by the profile that shares with a word`)
    }
    let state = await serialState()
    opened = await within(() => evaluate(`!!(${TAB}.session?.sharing)`), 8000)
    expect(`SHARE-1: a profile set to share has its port shared as soon as the port is open (${opened === null ? 'not within the time' : `within ${opened} ms`})`, state, s => s.open && s.network === false && s.port === WORD_PORT && s.shareAddress === `127.0.0.1:${SHARE_PORT}`)
    expect('SHARE-2: the terminal says where the port is shared', await rows(), list => list.some(row => /串口已共享，地址 127\.0\.0\.1|Port shared at 127\.0\.0\.1/.test(row)))
    expect('SHARE-3: the toolbar says the port is shared, with a way to stop it', await toolbarText(), text => /共享中 · 127\.0\.0\.1|Shared at 127\.0\.0\.1/.test(text) && /停止共享|Stop sharing/.test(text))
    expect('SHARE-4: the toolbar offers no way to share what is shared already', await evaluate(`!!(${toolbarButton('共享|Share')})`), false)
    const watching = await watchThePort()
    expect('SHARE-5: the wraps are on the port the profile names', watching, { path: WORD_PORT, open: true })
    startTheOther()
    put('a-ready', String(SHARE_PORT))

    // ---- a client without the word, and one with a wrong one: turned away, and said so here ----------------------
    const wrongTried = await waitFor('b-wrong-tried')
    const turnedAway = (await rows()).filter(row => /已拒绝 .*：它没有说出口令|turned away: .*: it did not say the word/.test(row)).length
    expect(`SHARE-6: a client without the word and one with a wrong one are each turned away, and said so here (${wrongTried === null ? 'the other side did not come in time' : 'the other side having tried both'})`, [wrongTried !== null, turnedAway, (await serialState()).shareClient], ([came, count, client]) => came && count >= 2 && client === null)
    await page.shot(`${shotDir}/serial-share-2-turned-away.png`)

    // ---- the client with the word ------------------------------------------------------------------------------------------
    const came = await waitFor('b-open')
    expect(`SHARE-7: the client with the word is let in (${came === null ? 'not within the time' : 'the other side says so'})`, (await serialState()).shareClient, client => typeof client === 'string' && client.length > 0)
    expect('SHARE-8: the toolbar shows that a client is attached', [await toolbarText(), await sharingLight()], ([text, light]) => /客户端已连接/.test(text) && light?.green === true && light.amber === false)
    const typed = await waitFor('b-typed')
    let took = null
    if (typed !== null) {
      took = await within(async () => (await seenText()).includes(typed.trim()), 6000)
    }
    expect(`SHARE-9: what is typed in the other instance reaches this port, word and all (${took === null ? 'not within the time' : `within ${took} ms`})`, [typed, await seen()], ([text, seenNow]) => text !== null && text.trim().length > 0 && seenNow.written.join('').includes(text.trim()))
    await page.shot(`${shotDir}/serial-share-3-client-attached.png`)

    // ---- sharing stopped: the client's session ends, and the port is closed --------------------------------------------------
    const stop = `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar a')].find(a => /停止共享|Stop sharing/.test(a.textContent))`
    await click(stop, 1000)
    took = await within(async () => !(await serialState()).sharing, 5000)
    expect(`SHARE-10: Stop sharing ends the sharing, the port staying open (${took === null ? 'not within the time' : `within ${took} ms`})`, await serialState(), s => s.open === true && s.sharing === false && s.shareAddress === null)
    expect('SHARE-11: nothing listens on the port any more', await refused(SHARE_PORT), true)
    expect('SHARE-12: the Share button is offered again, and the sharing is no longer told of', [await evaluate(`!!(${toolbarButton('共享|Share')})`), await toolbarText()], ([offered, text]) => offered === true && !/共享中 ·|Shared at /.test(text))
    // what was clicked to stop the sharing went with it: the terminal has the focus back, and what is typed goes to the port
    await evaluate(`window.__seen.written.length = 0`)
    await typeText('typed after the stop')
    took = await within(async () => (await seenText()).includes('typed after the stop'), 3000)
    expect(`SHARE-12b: after Stop sharing, the terminal has the focus again: what is typed for real reaches the port (${took === null ? 'not within the time' : `within ${took} ms`})`, [await evaluate(`document.activeElement === ${TAB}.frontend?.xterm?.textarea`), await seenText()], ([hasFocus, text]) => hasFocus === true && text.includes('typed after the stop'))
    const code = await Promise.race([peerDone, within(() => false, 60000).then(() => 'still running')])
    console.log(`        the other instance ended with ${code === 'still running' ? 'nothing: it is still running' : `code ${code}`}`)
    expect('SHARE-13: the other instance is told of the end by its own checks, and ends well', code, c => c === 0)
    await closeLastTab()

    // ---- a profile set to share with no address to listen at: nothing is shared, and said so --------------------------------------
    await openProfilePicker()
    await pickInList('SHARE-NOWHERE')
    let nowhere = await within(() => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`), 15000)
    if (nowhere === null) {
      skipped(`${WORD_PORT} could not be opened a second time by the profile that names no address to listen at`)
    }
    await within(async () => (await rows()).some(row => /没有共享|not shared/.test(row)), 4000)
    expect('SHARE-14: the port is open, and not shared, a profile naming no address to listen at being not one to share for every network', await serialState(), s => s.open === true && s.sharing === false && s.shareAddress === null && s.port === WORD_PORT)
    expect('SHARE-15: the terminal says why it is not shared', await rows(), list => list.some(row => /串口没有共享：没有填要监听的地址|not shared: no address to listen at was given/.test(row)))
    expect('SHARE-16: nothing listens on the port, and the toolbar offers to share it by hand', [await refused(SHARE_PORT), await evaluate(`!!(${toolbarButton('共享|Share')})`)], ([isRefused, offered]) => isRefused === true && offered === true)
    await page.shot(`${shotDir}/serial-share-5-no-address.png`)
    await closeLastTab()
  } else {
    // ==== the editor of a profile: the block of sharing, with a real click and real keys ======================================
    await click(`[...document.querySelectorAll('app-root button.btn-tab-bar')].find(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`, 1200)
    if (!await evaluate(`!!document.querySelector('settings-tab')`)) throw new Error('the settings did not open')
    const settingsTitle = await evaluate(`document.querySelector('settings-tab') ? ng.getComponent(document.querySelector('settings-tab')).title : null`)
    await click(`[...document.querySelectorAll('settings-tab .nav-link')].find(e => /^(Profiles & connections|配置和连接)$/.test((e.textContent || '').trim()))`, 800)
    await click(`[...document.querySelectorAll('settings-tab button.btn-primary')].find(b => /新建|New/.test(b.textContent || ''))`, 500)
    await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(b => /^(新配置|New profile)$/.test((b.textContent || '').trim()))`, 900)
    await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^(串口连接|Serial connection)$/.test((e.querySelector('.title')?.textContent ?? '').trim()))`, 1200)
    /** The element Angular made for the editor of the serial profile, which has no name of its own */
    const EDITOR = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'foundPorts' in c } catch { return false } })`
    /** A line of the editor's form, found by its title */
    const LINE = label => `[...(${EDITOR})?.querySelectorAll('.form-line') ?? []].find(l => /^(${label})$/.test(l.querySelector('.title')?.textContent.trim() || ''))`
    const SHARE_LINE = LINE('共享到网络|Share on the network')
    /** The rows the block of sharing is laid over: the one with its switch, and the one of the word after it, while it is shown */
    const SHARE_ROWS = `[(${SHARE_LINE})?.closest('.row'), (${SHARE_LINE})?.closest('.row')?.nextElementSibling].filter(r => r?.matches('.row') && /共享到网络|Share on the network|口令|Word/.test(r.querySelector('.title')?.textContent || ''))`
    /** What the block of sharing shows, and what the profile has of it */
    const shareBlock = () => evaluate(`(() => { const rows = ${SHARE_ROWS}; if (!rows.length) return null; const p = ng.getComponent(${EDITOR}).profile.options.share; const all = s => rows.flatMap(r => [...r.querySelectorAll(s)]); const list = all('select')[0]; const number = all('input[type="number"]')[0]; const word = all('input[type="text"]').filter(i => i.placeholder !== '192.168.1.10')[0]; return { enabled: p.enabled, host: p.host, port: p.port, word: p.word, scope: list?.value ?? null, portShown: number?.value ?? null, wordShown: word?.value ?? null, fields: all('input, select').length, address: all('input[placeholder="192.168.1.10"]').length > 0 } })()`)
    const theToggle = `(${SHARE_LINE})?.querySelector('toggle input')`
    const theList = `(${SHARE_LINE})?.closest('.row')?.querySelector('select')`
    const thePort = `(${SHARE_LINE})?.closest('.row')?.querySelector('input[type="number"]')`
    const theWord = `(${LINE('口令|Word')})?.querySelector('input[type="text"]')`
    const theAddress = `(${SHARE_LINE})?.closest('.row')?.querySelector('input[placeholder="192.168.1.10"]')`
    const profilesSaved = () => evaluate(`ng.getComponent(document.querySelector('settings-tab')).config.store.profiles.length`)

    expect('EDIT-1: the editor of a port of this machine has the block of sharing, off to begin with, with nothing to set while it is off', await shareBlock(), b => b !== null && b.enabled === false && b.fields === 1 && b.host === '127.0.0.1' && b.port === 0 && b.word === '')
    await click(theToggle, 600)
    expect('EDIT-2: switched on, it has where to listen, this machine only, and a port, 0 for one that is free', await shareBlock(), b => b.enabled === true && b.fields === 4 && b.scope === 'loopback' && b.portShown === '0' && b.address === false)
    // the list of where to listen, by keys: this machine only, every network, another address
    await evaluate(`(() => { ${theList}?.focus(); return true })()`)
    await key('ArrowDown', 'ArrowDown', 40, 0, undefined, 300)
    expect('EDIT-3: every network chosen has nothing more to set: the other machines are told where to reach the port once it is shared', await shareBlock(), b => b.scope === 'any' && b.address === false && b.fields === 4)
    await key('ArrowDown', 'ArrowDown', 40, 0, undefined, 400)
    expect('EDIT-4: another address chosen has a field for it', await shareBlock(), b => b.scope === 'other' && b.address === true && b.fields === 5)
    // the address the list had before is no start for one of its own: nothing is to be cleared before typing
    expect('EDIT-4b: the field starts empty, with an example as its hint, and the profile has no address until one is typed', [await evaluate(`[(${theAddress})?.value, (${theAddress})?.placeholder]`), (await shareBlock()).host], ([[value, placeholder], host]) => value === '' && placeholder === '192.168.1.10' && host === '')
    await click(theAddress, 300)
    await typeText('192.168.1.50')
    await click(thePort, 300)
    await key('a', 'KeyA', 65, 2, undefined, 200)
    await key('Backspace', 'Backspace', 8)
    await typeText('2218')
    await click(theWord, 300)
    await typeText('letmein')
    await evaluate(`(() => { ${theWord}?.blur(); return true })()`)
    await sleep(400)
    expect('EDIT-5: the address, the port and the word typed are what the profile has', await shareBlock(), b => b.enabled === true && b.host === '192.168.1.50' && Number(b.port) === 2218 && b.word === 'letmein' && b.portShown === '2218' && b.wordShown === 'letmein')
    await page.shot(`${shotDir}/serial-share-0-editor.png`)
    await click(theToggle, 500)
    expect('EDIT-6: switched off, nothing is to be set, and what was set is kept', await shareBlock(), b => b.enabled === false && b.fields === 1 && b.host === '192.168.1.50' && Number(b.port) === 2218 && b.word === 'letmein')
    await click(theToggle, 500)
    expect('EDIT-7: switched on again, it shows what was kept', await shareBlock(), b => b.enabled === true && b.scope === 'other' && b.address === true && b.portShown === '2218' && b.wordShown === 'letmein')
    const beforeLeaving = await profilesSaved()
    await key('Escape', 'Escape', 27, 0, undefined, 800)
    expect('EDIT-8: the editor is left with Escape, and saves nothing by itself', [await evaluate(`!!(${SHARE_LINE})`), await profilesSaved()], ([still, saved]) => still === false && saved === beforeLeaving)
    await closeTab(page, settingsTitle)

    // ==== from the toolbar ===========================================================================================
    // The ports of this machine as the picker lists them, less those not to be opened: the first that opens is shared
    await openProfilePicker()
    const skip = (process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
    const candidates = (await selectorTitles()).map(t => /^COM\d+/.exec(t)?.[0]).filter(Boolean).filter(p => !skip.includes(p.toUpperCase()))
    await key('Escape', 'Escape', 27, 0, undefined, 400)
    console.log(`        ports to try: ${candidates.join(', ') || '(none)'}`)
    if (!candidates.length) {
      skipped('no serial port on this machine is free to test with')
    }
    expect('SHARE-1: nothing listens on the port before any is shared', await refused(SHARE_PORT), true)

    let com = null
    for (const candidate of candidates) {
      await openProfilePicker()
      await pickInList('SHARE-BUTTON')
      // the profile has no port: the list of the ports is asked for, where one that will not open gives way to the next
      await pickInList(candidate, 'ports')
      const opened = await within(() => evaluate(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`), 8000)
      if (opened !== null) {
        com = candidate
        break
      }
      await closeLastTab()
    }
    if (!com) {
      skipped('no serial port on this machine could be opened by this test')
    }
    let state = await serialState()
    expect('SHARE-2: the port is open and not shared, a profile set to share nothing', state, s => s.open && s.network === false && s.port === com && s.sharing === false && s.shareAddress === null && s.baudrate === 115200)
    expect('SHARE-3: and still nothing listens on the port', await refused(SHARE_PORT), true)
    expect('SHARE-4: the toolbar offers to share the port, and says nothing of sharing yet', [await evaluate(`!!(${toolbarButton('共享|Share')})`), await toolbarText()], ([offered, text]) => offered === true && !/共享中 ·|Shared at /.test(text))
    const watching = await watchThePort()
    expect('SHARE-5: the wraps are on the port that was opened', watching, { path: com, open: true })

    // ---- Share, clicked: asked where to listen -------------------------------------------------------------------------
    await click(toolbarButton('共享|Share'), 600)
    await page.until(`!!document.querySelector('selector-modal')`, 30, 150)
    expect('SHARE-6: a list asks where to listen, this machine only and every network among it', [await evaluate(`(document.querySelector('selector-modal input.form-control-lg')?.placeholder ?? '')`), await selectorTitles()], ([asked, titles]) => /共享串口|Share the port/.test(asked) && titles.some(t => /仅本机|This machine only/.test(t)) && titles.some(t => /所有网络|Every network/.test(t)))
    const notYet = await serialState()
    expect('SHARE-7: nothing is shared until a place is chosen', [notYet.sharing, await refused(SHARE_PORT)], ([sharing, isRefused]) => sharing === false && isRefused === true)
    await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^(仅本机（127\.0\.0\.1）|This machine only \(127\.0\.0\.1\))$/.test((e.querySelector('.title')?.textContent ?? '').trim()))`, 1200)
    let took = await within(() => evaluate(`!!(${TAB}.session?.sharing)`), 8000)
    state = await serialState()
    expect(`SHARE-8: with this machine only chosen, the port is shared at the port the profile names, on 127.0.0.1 (${took === null ? 'not within the time' : `within ${took} ms`})`, state, s => s.open && s.sharing && s.shareAddress === `127.0.0.1:${SHARE_PORT}` && s.shareClient === null)
    // asked from the session itself: a connection made to the port to see would be let in as the client
    expect('SHARE-9: the port is listening, as the session says, on this machine only', await evaluate(`(() => { const share = ${TAB}.session.share; return { listening: share?.listening ?? null, host: share?.listenerHost ?? null } })()`), r => r.listening === true && r.host === '127.0.0.1')
    expect('SHARE-10: the terminal says where the port is shared, this machine only, with no other address named', await rows(), list => list.some(row => /串口已共享，地址 127\.0\.0\.1|Port shared at 127\.0\.0\.1/.test(row)) && !list.some(row => /其他机器通过|Other machines reach/.test(row)))
    expect('SHARE-11: the toolbar says the port is shared with no client yet, and offers to stop it', [await toolbarText(), await sharingLight(), await evaluate(`!!(${toolbarButton('共享|Share')})`)], ([text, light, offered]) => /共享中 · 127\.0\.0\.1/.test(text) && !/客户端已连接/.test(text) && light?.amber === true && light.green === false && /停止共享|Stop sharing/.test(text) && offered === false)
    await page.shot(`${shotDir}/serial-share-1-shared.png`)

    // ---- typed here, with no client attached: the terminal has the focus back after the list ---------------------
    // the list had the focus, as the button that opened it had, and both are gone once the port is shared
    const focused = () => evaluate(`document.activeElement === ${TAB}.frontend?.xterm?.textarea`)
    // emptied where it is: the wrap goes on writing into the array it was given
    await evaluate(`window.__seen.written.length = 0`)
    await typeText('typed here')
    took = await within(async () => (await seenText()).includes('typed here'), 3000)
    expect(`SHARE-11b: after Share, the terminal has the focus again: what is typed for real reaches the port, with no client attached (${took === null ? 'not within the time' : `within ${took} ms`})`, [await focused(), await seenText()], ([hasFocus, text]) => hasFocus === true && text.includes('typed here'))

    // ---- the other instance ------------------------------------------------------------------------------------------
    startTheOther()
    put('a-ready', String(SHARE_PORT))
    const came = await waitFor('b-open')
    took = came === null ? null : await within(async () => typeof (await serialState()).shareClient === 'string', 5000)
    expect(`SHARE-12: the other instance connects, and the port has a client (${took === null ? 'not within the time' : `within ${took} ms`})`, [await serialState(), await rows()], ([s, list]) => typeof s.shareClient === 'string' && s.sharing === true && list.some(row => /已连接/.test(row) && /共享/.test(row)))
    expect('SHARE-13: the toolbar shows that a client is attached', [await toolbarText(), await sharingLight()], ([text, light]) => /客户端已连接/.test(text) && light?.green === true && light.amber === false)

    // ---- typed there, to this port -------------------------------------------------------------------------------------
    const typed = await waitFor('b-typed')
    took = null
    if (typed !== null) {
      took = await within(async () => (await seenText()).includes(typed.trim()), 6000)
    }
    expect(`SHARE-14: what is typed for real in the other instance reaches this port, as it was typed (${took === null ? 'not within the time' : `within ${took} ms`})`, [typed, await seen()], ([text, seenNow]) => text !== null && text.trim().length > 0 && seenNow.written.join('').includes(text.trim()))
    expect('SHARE-15: with the echoes off, nothing of it is put on this terminal by the typing itself', await rows(), list => !list.some(row => row.includes('hello from B')))

    // ---- given to the port to say: on the other side's terminal --------------------------------------------------------
    await evaluate(`(() => { ${TAB}.session.serial.push(Buffer.from('FROM-DEVICE\\r\\n', 'latin1')); return true })()`)
    put('a-sent', 'FROM-DEVICE')
    took = await within(() => rowHas('FROM-DEVICE'), 4000)
    expect(`SHARE-16: what the port has to say is on this terminal too, as before the sharing (${took === null ? 'not within the time' : `within ${took} ms`}; given to the port by the suite, nothing being wired to ${com})`, await rows(), list => list.some(row => row.includes('FROM-DEVICE')))

    // ---- changed there, set here -----------------------------------------------------------------------------------------
    const rated = await waitFor('b-rate')
    took = null
    if (rated !== null) {
      took = await within(async () => (await seen()).updated.some(x => x.baudRate === 9600), 6000)
    }
    expect(`SHARE-17: a baud rate chosen in the other instance is set on this port (${took === null ? 'not within the time' : `within ${took} ms`})`, [await seen(), await serialState()], ([seenNow, s]) => seenNow.updated.some(x => x.baudRate === 9600) && s.open === true && s.baudrate === 9600 && s.title === `${com} @ 9600`)
    expect('SHARE-18: the terminal says the client changed the rate', await rows(), list => list.some(row => /客户端把波特率改成了 9600|changed the baud rate to 9600/.test(row)))
    const lined = await waitFor('b-dtr')
    took = null
    if (lined !== null) {
      // the port has it, the session has it, and the toolbar says it: all within the time
      took = await within(async () => {
        const s = await serialState()
        const lit = await evaluate(`(${toolbarButton('DTR')})?.classList.contains('btn-info')`)
        return (await seen()).set.some(x => x.dtr === false) && s.dtr === false && lit === false
      }, 6000)
    }
    expect(`SHARE-19: the DTR line dropped in the other instance is dropped on this port, and the toolbar here says so (${took === null ? 'not within the time' : `within ${took} ms`})`, [await seen(), await serialState(), await evaluate(`(${toolbarButton('DTR')})?.classList.contains('btn-info')`)], ([seenNow, s, lit]) => seenNow.set.some(x => x.dtr === false) && s.dtr === false && lit === false)
    await page.shot(`${shotDir}/serial-share-4-changed-from-there.png`)

    // ---- a second client --------------------------------------------------------------------------------------------------
    const second = await secondClient(SHARE_PORT)
    await within(() => rowHas('：已有一个客户端连着'), 4000)
    expect('SHARE-20: a second client is let in only to be closed at once', second, r => r.accepted === true && r.closedAfterMs !== null && r.closedAfterMs < 4000)
    expect('SHARE-21: the terminal says it was turned away, and the first client stays', [await rows(), (await serialState()).shareClient], ([list, client]) => list.some(row => /已拒绝 .*：已有一个客户端连着|turned away: .*: a client is attached already/.test(row)) && typeof client === 'string')

    // ---- the tab closed: the other side's session ends, and nothing listens any more ----------------------------------------
    put('a-closing')
    await closeLastTab()
    expect('SHARE-22: with the tab closed nothing listens on the port', await refused(SHARE_PORT), true)
    const code = await Promise.race([peerDone, within(() => false, 60000).then(() => 'still running')])
    console.log(`        the other instance ended with ${code === 'still running' ? 'nothing: it is still running' : `code ${code}`}`)
    expect('SHARE-23: the other instance sees its session ended and does not wait for a device, by its own checks, and ends well', code, c => c === 0)
  }
} finally {
  put('a-closing')
  await endTheOther()
}

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
