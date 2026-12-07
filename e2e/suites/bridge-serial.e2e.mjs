// The tools of the AI bridge that act on a serial session, on a real COM port opened through the
// interface: DTR and RTS set, Break held, each asked about unless approvals are off, each in the
// audit log, and neither on a session that is not a serial one or is read-only.
//
// The port is TABBY_TEST_SERIAL_CONTROL_PORT, COM1 unless set: the port of the motherboard, to which
// usually nothing is wired. On an adapter a line that drops may well reset a board. A port named in
// TABBY_TEST_SERIAL_SKIP is never used.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const MCP_PORT = Number(process.env.TABBY_TEST_MCP_PORT || 18442)
const WANTED = (process.env.TABBY_TEST_SERIAL_CONTROL_PORT || 'COM1').toUpperCase()

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
const skip = why => {
  console.log(`SKIP  ${why}`)
  page.close()
  console.log(`\ndone: 0 failed`)
  process.exit(0)
}

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(800)

// the last serial tab, as the serial suite has it
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const TOOLS = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tools`
const BRIDGE = `${TOOLS}.aiBridge`
const click = async (expr, wait = 300) => {
  const r = await page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
  if (!r || !r.w || !r.h || r.x < 0 || r.y < 0 || r.x > 1280 || r.y > 900) throw new Error(`not on the screen: ${expr} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
const openProfilePicker = async () => {
  const idx = await page.evaluate(`(() => { const root = ng.getComponent(document.querySelector('app-root')); return (root.leftToolbarButtons || []).findIndex(b => /配置|Profiles|connections/i.test(b.label || '')) })()`)
  await click(`document.querySelectorAll('button.btn-tab-bar')[${idx}]`)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await sleep(400)
}
const pickerItems = () => page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)
/** The state of the lines on the serial tab, and of the toolbar's buttons for them */
const shown = () => page.evaluate(`(() => { const tab = [...document.querySelectorAll('serial-tab')].at(-1); const btn = label => [...tab.querySelectorAll('terminal-toolbar button')].find(b => b.textContent.trim() === label); const t = ng.getComponent(tab); return { dtr: t.session.dtr, rts: t.session.rts, dtrOn: btn('DTR')?.classList.contains('btn-info'), rtsOn: btn('RTS')?.classList.contains('btn-info') } })()`)
const auditOf = tool => page.evaluate(`(${BRIDGE}.auditEntries() || []).filter(e => e.tool === '${tool}').map(e => e.summary + ' -> ' + e.outcome)`)

// ---- the bridge, over HTTP as an MCP client reaches it
let nextId = 1
const rpc = async (method, params) => {
  const res = await fetch(`http://127.0.0.1:${MCP_PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  return (await res.json()).result
}
/** Calls a tool; what it says is the JSON it answers, or `{ isError, text }` when it answers an error */
const call = async (name, args) => {
  const result = await rpc('tools/call', { name, arguments: args })
  if (result?.isError) return { isError: true, text: result.content?.[0]?.text || '' }
  try { return JSON.parse(result?.content?.[0]?.text || '{}') } catch { return { raw: result?.content?.[0]?.text } }
}
const sessionsOf = async () => (await call('list_sessions', {})).sessions

// ---- the port
if ((process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean).includes(WANTED)) {
  skip(`${WANTED} is named in TABBY_TEST_SERIAL_SKIP, and it is the only port this suite sets the lines of`)
}
await openProfilePicker()
const listed = await pickerItems()
if (!listed.some(title => title.startsWith(WANTED))) {
  await key('Escape', 'Escape', 27)
  skip(`${WANTED} is not on this machine`)
}
const index = listed.findIndex(title => title.startsWith(WANTED))
await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 600)
// the baud rate is asked for unless this port was opened before
if (await page.until(`!!document.querySelector('selector-modal')`, 10, 150)) {
  await typeText('115200')
  await key('Enter', 'Enter', 13, '\r')
}
const open = await page.until(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`, 30, 250)
if (!open) {
  const said = await page.evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return ''; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines.slice(-2).join(' | ').slice(0, 160) })()`)
  skip(`${WANTED} would not open: ${said}`)
}
// every setting of the lines is kept as it reaches the driver
await page.evaluate(`(() => { const s = ${TAB}.session.serial; window.__sets = []; const set = s.set.bind(s); s.set = (options, callback) => { window.__sets.push({ at: Math.round(performance.now()), ...options }); return set(options, callback) }; return true })()`)

// ---- a terminal tab too, for what is not a serial session
await page.evaluate(`(async () => { const root = ng.getComponent(document.querySelector('app-root')); const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')); if (btn) await btn.run(); return true })()`)
await page.until(`!!document.querySelector('session-tools-compose-bar')`, 40, 300)
await sleep(1500)

const names = (await rpc('tools/list', {})).tools.map(t => t.name)
expect('BSL-1: the bridge offers the two tools', names, n => n.includes('serial_set_lines') && n.includes('serial_break'))

let sessions = await sessionsOf()
const serial = sessions.find(s => s.type === 'serial')
const local = sessions.find(s => s.type !== 'serial')
expect('BSL-2: the serial session is listed, with its lines as a port opens with them', serial, s => s && s.target === `${WANTED} @ 115200` && s.access === 'write' && s.lines?.dtr === true && s.lines?.rts === true)
expect('BSL-3: a session that is not a serial one is listed without lines', local, s => s && s.lines === undefined)
const tabId = serial.tabId

// ---- setting the lines, with approvals off
const lowered = await call('serial_set_lines', { tabId, dtr: false })
expect('BSL-4: DTR is lowered, and RTS left as it was', lowered, r => r.dtr === false && r.rts === true)
expect('BSL-5: the toolbar shows it: the DTR button is no longer lit', await shown(), s => s.dtr === false && s.dtrOn === false && s.rtsOn === true)
const sets = await page.evaluate('window.__sets.splice(0)')
expect('BSL-6: the driver was asked for all the lines at once, as the library fills in the rest', sets, list => list.length === 1 && list[0].dtr === false && list[0].rts === true && list[0].brk === false && list[0].cts === false)

const both = await call('serial_set_lines', { tabId, dtr: true, rts: false })
expect('BSL-7: both lines set as given', [both, await shown()], ([r, s]) => r.dtr === true && r.rts === false && s.dtrOn === true && s.rtsOn === false)

const neither = await call('serial_set_lines', { tabId })
expect('BSL-8: with neither line given, nothing is done and it says so', neither, r => r.isError === true && /dtr, rts or both/.test(r.text))

const notSerial = await call('serial_set_lines', { tabId: local.tabId, dtr: false })
expect('BSL-9: on a session that is not a serial one it says so', notSerial, r => r.isError === true && /not a serial one/.test(r.text))
const breakNotSerial = await call('serial_break', { tabId: local.tabId })
expect('BSL-9a: and Break is not sent on one either', breakNotSerial, r => r.isError === true && /not a serial one/.test(r.text))

sessions = await sessionsOf()
expect('BSL-10: list_sessions tells the lines as they are now', sessions.find(s => s.tabId === tabId).lines, { dtr: true, rts: false })

// ---- the toolbar's own button, and the bridge sees it: the serial tab is brought to the front first, as a tab is shown in its wrapper
await page.evaluate(`(() => { const app = ng.getComponent(document.querySelector('app-root')).app; const t = ${TAB}; app.selectTab(t.parent ?? t); return true })()`)
await sleep(600)
await click(`[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')].find(b => b.textContent.trim() === 'RTS')`)
expect('BSL-11: a real click on the RTS button of the toolbar raises the line, and list_sessions says so', [(await shown()).rtsOn, (await sessionsOf()).find(s => s.tabId === tabId).lines], ([on, lines]) => on === true && lines.rts === true)

// ---- Break
await page.evaluate('window.__sets.splice(0)')
const t0 = Date.now()
const held = await call('serial_break', { tabId, durationMs: 250 })
const took = Date.now() - t0
expect('BSL-12: Break is held for as long as asked, then let go, before the call answers', { held, took }, r => r.held.held === true && r.held.durationMs === 250 && r.took >= 240 && r.took < 3000)
const breakSets = await page.evaluate('window.__sets.splice(0)')
expect('BSL-13: the driver had Break, and then had it let go', breakSets, list => list.length === 2 && list[0].brk === true && list[1].brk === false && list[1].at - list[0].at >= 230)
const tooLong = await call('serial_break', { tabId, durationMs: 60000 })
expect('BSL-14: a Break too long to hold is refused and says how long one may be', tooLong, r => r.isError === true && /1 to 5000/.test(r.text))
expect('BSL-15: the audit log has the lines set and Break held', { lines: await auditOf('serial_set_lines'), brk: await auditOf('serial_break') }, a => a.lines.includes('DTR lowered -> applied') && a.lines.includes('DTR raised, RTS lowered -> applied') && a.brk.includes('Break, 250 ms -> held'))

// ---- read-only
await page.evaluate(`(() => { ${BRIDGE}.setAccessFor(${TAB}, 'read'); return true })()`)
const readOnly = await call('serial_set_lines', { tabId, dtr: false })
expect('BSL-16: a session that is read-only for the AI has its lines left alone', [readOnly, await shown()], ([r, s]) => r.isError === true && /read-only/.test(r.text) && s.dtr === true)
await page.evaluate(`(() => { ${BRIDGE}.setAccessFor(${TAB}, 'write'); return true })()`)

// ---- asked about, in the modes that ask
await page.evaluate(`(() => { ${BRIDGE}.cfg.approvalMode = 'dangerous'; return true })()`)
const asked = call('serial_set_lines', { tabId, dtr: false })
const appeared = await page.until(`(() => { const m = document.querySelector('ngb-modal-window'); return !!(m && m.textContent.includes('serial_set_lines')) })()`, 40, 150)
const modal = await page.evaluate(`(() => { const m = document.querySelector('ngb-modal-window'); return m ? { tool: m.querySelector('.badge')?.textContent.trim(), asked: m.querySelector('pre')?.textContent.trim(), risk: m.querySelector('.alert')?.textContent.replace(/\\s+/g, ' ').trim(), allowIsDanger: !!m.querySelector('.modal-footer .btn-danger') } : null })()`)
// what is asked about, and the reason, are said in the language of the interface: the Chinese catalogs have them
const saidInChinese = process.env.TABBY_TEST_LANG !== 'en-US'
expect('BSL-17: setting the lines is asked about even where only risky commands are, and the danger is told in the language of the interface', [appeared, modal, saidInChinese], ([a, m, zh]) => a === true && m.tool === 'serial_set_lines' && m.asked === (zh ? '拉低 DTR' : 'Lower DTR') && m.allowIsDanger === true && (zh ? /DTR/.test(m.risk) && /复位|重設/.test(m.risk) : /resets many devices/.test(m.risk)))
await page.shot(`${shotDir}/bridge-serial-approval.png`)
await click(`document.querySelector('ngb-modal-window .modal-footer .btn-secondary')`, 500)
const denied = await asked
expect('BSL-18: denied, the line stays', [denied, await shown()], ([d, s]) => d.isError === true && /denied/i.test(d.text) && s.dtr === true)
expect('BSL-19: and the audit log says it was denied', await auditOf('serial_set_lines'), a => a.includes('DTR lowered -> denied_by_user'))

const askedBreak = call('serial_break', { tabId, durationMs: 120 })
const breakAppeared = await page.until(`(() => { const m = document.querySelector('ngb-modal-window'); return !!(m && m.textContent.includes('serial_break')) })()`, 40, 150)
const breakAsked = await page.evaluate(`document.querySelector('ngb-modal-window pre')?.textContent.trim()`)
await click(`document.querySelector('ngb-modal-window .modal-footer .btn-danger')`, 300)
const allowedBreak = await askedBreak
expect('BSL-20: Break is asked about too, and goes as allowed', [breakAppeared, allowedBreak, breakAsked], ([a, r, text]) => a === true && r.held === true && r.durationMs === 120 && text === (saidInChinese ? '发送 Break，持续 120 毫秒' : 'Break for 120 ms'))

// ---- as it was
await page.evaluate(`(() => { ${BRIDGE}.cfg.approvalMode = 'never'; return true })()`)
const restored = await call('serial_set_lines', { tabId, dtr: true, rts: true })
expect('BSL-22: the lines are left as the port opened with them', [restored, await shown()], ([r, s]) => r.dtr === true && r.rts === true && s.dtrOn === true && s.rtsOn === true)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
