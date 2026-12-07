// The search of the log viewer, a trigger that fires once across a config save, and the AI terminal
// bridge over real HTTP: no stale prompt, slow commands waited for, wait_for on fresh output only,
// and send_key asking under "always ask". Needs TABBY_TEST_MCP_PORT and a config with a trigger
// rule on BOOTMARK and the bridge on that port, as e2e/regress.mjs gives it.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const MCP_PORT = Number(process.env.TABBY_TEST_MCP_PORT || 18442)
const CR = String.fromCharCode(13), LF = String.fromCharCode(10)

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

// What is asked to be shown as a notice from here on is kept, so that "nothing was shown" can be told too
await page.evaluate(`(() => {
  window.__notices = [];
  const n = ${TOOLS}.notifications;
  const orig = n.notice.bind(n);
  n.notice = (message, title) => { window.__notices.push(String(message)); return orig(message, title) };
  return true;
})()`)
const center = async expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
const clickAt = async r => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}
const click = async (expr, wait = 250) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await clickAt(r)
  await sleep(wait)
  return r
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(20)
  }
}
const key = async (k, code, vk, modifiers = 0, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(250)
}
const notices = text => page.evaluate(`(window.__notices || []).filter(t => t.includes(${JSON.stringify(text)})).length`)
const emit = text => page.evaluate(`(() => { ${TAB}.session.emitOutput(Buffer.from(${JSON.stringify(text)}, 'utf8')); return true })()`)

// ============================================================ A. log viewer search
await page.evaluate(`(() => { ${TOOLS}.startLogging(${TAB}); return true })()`)
let s = ''
for (let i = 0; i < 300; i++) s += `log filler line ${i}\n`
s += 'LOG_NEEDLE_ONE is here\n'
for (let i = 0; i < 40; i++) s += `after the first ${i}\n`
s += 'LOG_NEEDLE_TWO is here\n'
for (let i = 0; i < 40; i++) s += `after the second ${i}\n`
await emit(s)
await sleep(1200)
const logFile = await page.evaluate(`(() => { const f = ${TOOLS}.getLogFilePath(${TAB}); ${TOOLS}.viewLog(${TAB}); return f })()`)
expect('LV-0: a log is being recorded and the viewer is asked for', logFile, f => typeof f === 'string' && f.length > 3)
await page.until(`(() => { const el = document.querySelector('session-tools-log-viewer'); try { const v = el && ng.getComponent(el); return !!(v && v.frontend && v.frontend.xterm && v.frontend.xterm.buffer.active.length > 50) } catch { return false } })()`, 80, 200)
await sleep(600)
const VIEWER = `ng.getComponent(document.querySelector('session-tools-log-viewer'))`

expect('LV-1: the viewer shows the recorded log', await page.evaluate(`(() => { const b = ${VIEWER}.frontend.xterm.buffer.active; let n = 0; for (let i = 0; i < b.length; i++) if ((b.getLine(i)?.translateToString(true) || '').includes('LOG_NEEDLE')) n++; return n })()`), n => n === 2)

await click(`document.querySelector('session-tools-log-viewer .log-viewer-toolbar button:has(.fa-search)')`)
await page.until(`(() => { const d = document.querySelector('session-tools-log-viewer terminal-find-dialog'); return !!(d && !d.classList.contains('d-none')) })()`, 30, 100)
await sleep(500)
expect('LV-2: the Search button opens the find dialog inside the viewer (it rendered nothing before)', true, true)
expect('LV-3: no leftover unknown <search-panel> element', await page.evaluate(`!!document.querySelector('session-tools-log-viewer search-panel')`), false)
expect('LV-4: the dialog opened with its text box focused', await page.evaluate(`document.activeElement === document.querySelector('session-tools-log-viewer terminal-find-dialog input[type="text"]')`), true)

// A search starts from what is in view. The viewer is put at the top of the log first: at its end, as
// it opens, the second match is in view in a tall window, and would be the first one found.
await page.evaluate(`(() => { ${VIEWER}.frontend.xterm.scrollToTop(); return true })()`)
await sleep(300)
await typeText('LOG_NEEDLE')
await key('Enter', 'Enter', 13, 0, CR)
await sleep(400)
const first = await page.evaluate(`(() => { const x = ${VIEWER}.frontend.xterm; const b = x.buffer.active; const sel = x.getSelectionPosition(); return sel ? { line: (b.getLine(sel.start.y)?.translateToString(true) || '').trim(), y: sel.start.y, view: b.viewportY, rows: x.rows } : null })()`)
expect('LV-5: Enter in the dialog finds the first match, and it is on screen', first, m => !!m && /LOG_NEEDLE_ONE/.test(m.line) && m.y >= m.view && m.y < m.view + m.rows)
await key('Enter', 'Enter', 13, 0, CR)
await sleep(400)
const second = await page.evaluate(`(() => { const x = ${VIEWER}.frontend.xterm; const b = x.buffer.active; const sel = x.getSelectionPosition(); return sel ? (b.getLine(sel.start.y)?.translateToString(true) || '').trim() : null })()`)
expect('LV-6: Enter again goes on to the second match', second, l => /LOG_NEEDLE_TWO/.test(l || ''))
await page.shot(`${shotDir}/m0-01-log-viewer-search.png`)

await key('Escape', 'Escape', 27)
await page.until(`(() => !document.querySelector('session-tools-log-viewer terminal-find-dialog'))()`, 30, 100)
expect('LV-7: Escape closes the dialog and leaves the viewer', await page.evaluate(`(() => ({ dialog: !!document.querySelector('session-tools-log-viewer terminal-find-dialog'), viewer: !!document.querySelector('session-tools-log-viewer') }))()`), { dialog: false, viewer: true })
await click(`document.querySelector('session-tools-log-viewer .xterm-screen')`)
await key('f', 'KeyF', 70, 2)
await page.until(`(() => { const d = document.querySelector('session-tools-log-viewer terminal-find-dialog'); return !!(d && !d.classList.contains('d-none')) })()`, 30, 100)
await sleep(400)
expect('LV-8: Ctrl+F in the viewer opens the dialog again', true, true)
await key('f', 'KeyF', 70, 2)
await sleep(300)
expect('LV-9: Ctrl+F again, with the focus in the dialog, keeps it open and goes back to its text box', await page.evaluate(`(() => { const d = document.querySelector('session-tools-log-viewer terminal-find-dialog'); return { open: !!d && !d.classList.contains('d-none'), focused: document.activeElement === d?.querySelector('input[type="text"]') } })()`), { open: true, focused: true })
await key('Escape', 'Escape', 27)
await page.until(`(() => !document.querySelector('session-tools-log-viewer terminal-find-dialog'))()`, 30, 100)

// ============================================================ B. trigger "once" across a settings save
await page.evaluate(`(() => { ${TOOLS}.focusTerminalTab(${TAB}); return true })()`)
await sleep(600)
await emit(`booting the board\nBOOTMARK seen for the first time\n`)
await sleep(600)
expect('TR-1: a rule that fires once notifies the first time its text comes', await notices('ONCE-FIRED'), 1)
await emit(`BOOTMARK seen again, same connection\n`)
await sleep(600)
expect('TR-2: it does not fire again on the same connection', await notices('ONCE-FIRED'), 1)
await page.evaluate(`(async () => { await ng.getComponent(document.querySelector('app-root')).config.save(); return true })()`)
await sleep(900)
await emit(`BOOTMARK seen after the settings were saved\n`)
await sleep(600)
expect('TR-3: and not after the settings were saved for some other reason (it did before)', await notices('ONCE-FIRED'), 1)
// the rule is edited: as a rule it is new
await page.evaluate(`(async () => { const c = ng.getComponent(document.querySelector('app-root')).config; c.store.sessionTools.triggers.rules[0].pattern = 'NEWMARK'; await c.save(); return true })()`)
await sleep(900)
await emit(`nothing of interest\n`)
await sleep(500)
await emit(`NEWMARK has arrived\n`)
await sleep(600)
expect('TR-4: a rule whose pattern was edited works from then on', await notices('ONCE-FIRED'), 2)

// ============================================================ C. AI bridge over HTTP
let nextId = 1
const rpc = async (method, params) => {
  const res = await fetch(`http://127.0.0.1:${MCP_PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  return (await res.json()).result
}
const call = async (name, args) => {
  const result = await rpc('tools/call', { name, arguments: args })
  if (result?.isError) return { isError: true, text: result.content?.[0]?.text || '' }
  try { return JSON.parse(result?.content?.[0]?.text || '{}') } catch { return { raw: result?.content?.[0]?.text } }
}
const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'm0-e2e', version: '1' } })
expect('AI-0: the MCP server answers on the port from the config', init?.serverInfo?.name, 'tabby-session-tools')
const toolsList = await rpc('tools/list', {})
const runSchema = toolsList.tools.find(t => t.name === 'run_command')?.inputSchema?.properties || {}
expect('AI-1: run_command offers firstOutputMs and describes how it tells a command is over', Object.keys(runSchema), keys => keys.includes('firstOutputMs') && keys.includes('quietMs'))

const sessions = (await call('list_sessions', {})).sessions
const tabId = (sessions.find(s => s.focused) || sessions[0]).tabId
expect('AI-2: the terminal is seen', sessions.length >= 1, true)

// The session has printed a prompt that is not finished with a line end, as prompts are
await emit('user@board# ')
await sleep(400)

const tail = await call('read_output', { tabId, maxLines: 5 })
const again = await call('read_output', { tabId, afterSeq: tail.nextSeq, maxLines: 20 })
expect('AI-3: read_output called again from where it ended does not go through the prompt again', again, r => r.text === '' && r.hasPartial === false)
expect('AI-4: the first read did end with the unfinished prompt line', tail, r => r.hasPartial === true && /user@board# $/.test(r.text))

const stale = await call('wait_for', { tabId, pattern: 'user@board#', timeoutMs: 1500 })
expect('AI-5: wait_for for the prompt that is already there is not matched at once (it was before)', stale, r => r.status === 'timeout')

const waiting = call('wait_for', { tabId, pattern: 'WAITMARK', timeoutMs: 8000 })
await sleep(400)
await call('send_input', { tabId, text: 'echo WAITMARK\r' })
const fresh = await waiting
expect('AI-6: wait_for matches what comes after it was called', fresh, r => r.status === 'matched' && /WAITMARK/.test(r.output))
await sleep(900)

const slow = await call('run_command', { tabId, command: 'ping -n 3 127.0.0.1 >nul & echo SLOW_DONE', timeoutMs: 15000 })
expect('AI-7: a command that prints nothing for two seconds is waited for, and its output comes back', slow, r => r.status === 'settled' && r.settledBy === 'prompt' && /SLOW_DONE/.test(r.output) && !/>\\s*$/.test(r.output))

const nothing = await call('run_command', { tabId, command: 'rem nothing at all to print', timeoutMs: 15000 })
expect('AI-8: a command that prints nothing is over as soon as the prompt is back, without the prompt in its output', nothing, r => r.status === 'settled' && r.settledBy === 'prompt' && /rem nothing at all to print/.test(r.output) && !/\n[^\\n]*>\\s*$/.test(r.output) && r.elapsedMs < 4000)

// send_key under "always ask"
await page.evaluate(`(() => { ${TOOLS}.aiBridge.cfg.approvalMode = 'always'; return true })()`)
const keyCall = call('send_key', { tabId, key: 'enter' })
await page.until(`(() => { const m = document.querySelector('ngb-modal-window'); return !!(m && m.textContent.includes('send_key')) })()`, 40, 150)
await sleep(400)
expect('AI-9: under "always ask", send_key asks before it sends (it did not before)', await page.evaluate(`(() => { const m = document.querySelector('ngb-modal-window'); return m ? { asks: m.textContent.includes('send_key'), command: (m.querySelector('pre')?.textContent || '').trim() } : null })()`), m => !!m && m.asks && m.command === 'enter')
await page.shot(`${shotDir}/m0-02-send-key-approval.png`)
await click(`document.querySelector('ngb-modal-window .modal-footer .btn-secondary')`, 500)
const denied = await keyCall
expect('AI-10: denying it sends nothing and says so', denied, d => d.isError === true && /denied/i.test(d.text))
expect('AI-11: the denial is in the audit log', await page.evaluate(`(${TOOLS}.aiBridge.auditEntries() || []).filter(e => e.tool === 'send_key').map(e => e.outcome)`), outcomes => outcomes.includes('denied_by_user'))
await page.evaluate(`(() => { ${TOOLS}.aiBridge.cfg.approvalMode = 'never'; return true })()`)
const sent = await call('send_key', { tabId, key: 'enter' })
expect('AI-12: without asking, send_key sends', sent, r => r.sent === true)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
