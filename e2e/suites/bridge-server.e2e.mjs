// The AI terminal bridge's MCP server: over HTTP, over stdio through extras/tabby-mcp-stdio.mjs,
// and what each tool does on a real terminal.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { connect, prepare, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
await prepare(page)
await page.refocus()

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

const tools = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tools`
const ai = `(${tools}).aiBridge`
const appSvc = `(${tools}).app`
const firstPane = `((${appSvc}).tabs[0].getFocusedTab ? (${appSvc}).tabs[0].getFocusedTab() : (${appSvc}).tabs[0])`

const clickElement = async selector => {
  const at = JSON.parse(await page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => {
      if (e.disabled) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
    });
    if (!el) return 'null';
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`))
  if (!at) throw new Error(`not clickable: ${selector}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: at.x, y: at.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: at.x, y: at.y })
  await sleep(450)
}

// Enable AI bridge on ephemeral port 0
const serverInfo = JSON.parse(await page.evaluate(`(async () => {
  const t = (${tools});
  t.config.store.sessionTools.aiBridge.port = 0;
  t.config.store.sessionTools.aiBridge.approvalMode = 'dangerous';
  t.config.store.sessionTools.aiBridge.enabled = true;
  await t.config.save();
  await t.aiBridge.syncServer();
  return JSON.stringify({
    running: t.aiBridge.running,
    port: t.aiBridge.listeningPort,
    token: t.aiBridge.token,
    error: t.aiBridge.lastError,
  });
})()`))

expect('M4.1: local MCP server started on 127.0.0.1 with auto-generated token', serverInfo, s => s.running && s.port > 0 && s.token.length >= 32 && !s.error)

const mcpUrl = `http://127.0.0.1:${serverInfo.port}/mcp`
const authHeaders = {
  'Content-Type': 'application/json',
  Authorization: `Bearer ${serverInfo.token}`,
}
let rpcId = 1
const mcpCall = async (method, params = {}) => {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  })
  return { status: res.status, json: await res.json() }
}
const callTool = async (name, args = {}) => {
  const { status, json } = await mcpCall('tools/call', { name, arguments: args })
  const text = json.result?.content?.[0]?.text ?? ''
  let data = null
  try { data = JSON.parse(text) } catch { /* plain error text */ }
  return { status, isError: !!json.result?.isError, text, data }
}

// Security checks
const healthRes = await fetch(`http://127.0.0.1:${serverInfo.port}/health`)
expect('M4.2a: GET /health returns 200 ok', { status: healthRes.status, body: await healthRes.json() }, { status: 200, body: { ok: true } })

const unauthRes = await fetch(mcpUrl, { method: 'POST', body: '{}' })
expect('M4.2b: POST /mcp without Bearer token is rejected (401)', unauthRes.status, 401)

const corsRes = await fetch(mcpUrl, {
  method: 'POST',
  headers: { ...authHeaders, Origin: 'https://evil.example' },
  body: '{}',
})
expect('M4.2c: POST /mcp with browser Origin header is rejected (403)', corsRes.status, 403)

// Protocol handshake + tools/list
const initRes = await mcpCall('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } })
expect('M4.3a: MCP initialize succeeds', initRes.status === 200 && initRes.json.result?.serverInfo?.name === 'tabby-session-tools', true)

const listToolsRes = await mcpCall('tools/list')
const toolNames = (listToolsRes.json.result?.tools || []).map(t => t.name)
expect('M4.3b: all 8 MCP tools are registered', toolNames, names =>
  ['list_sessions', 'read_screen', 'read_output', 'search_output', 'wait_for', 'run_command', 'send_input', 'send_key'].every(n => names.includes(n))
)

// Default-off isolation
const initialSessions = await callTool('list_sessions')
expect('M4.4: unauthorized tabs are hidden from list_sessions by default', initialSessions.data?.sessions, [])

// Authorize Tab 0 as read-only
await page.evaluate(`(() => { (${ai}).setAccessFor(${firstPane}, 'read'); return true; })()`)
await sleep(700)

const readBarInfo = JSON.parse(await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(e => e.textContent.includes('AI'));
  return JSON.stringify(el ? { text: el.textContent.trim(), cls: el.className, color: getComputedStyle(el).color } : null);
})()`))
expect('M4.5: status bar displays blue .active AI read-only badge', readBarInfo, x => x && x.cls.includes('active') && /AI/.test(x.text))

const readSessions = await callTool('list_sessions')
const tabId = readSessions.data?.sessions?.[0]?.tabId
expect('M4.6: list_sessions returns the read-authorized tab', !!tabId && readSessions.data.sessions[0].access === 'read', true)

// Run a command manually in terminal, then read via read_screen, read_output, search_output
await page.evaluate(`(() => { (${firstPane}).sendInput('echo AI_READ_MARKER_123\\r'); return true; })()`)
await sleep(900)

// Asked for fewer rows than the screen has, right after the connection, when the prompt is near the top of the screen and
// blank rows are below it: what was just said is read all the same, not the blank rows at the bottom
const screenRes = await callTool('read_screen', { tabId, lines: 30 })
expect('M4.7a: read_screen sees terminal output, on a screen taller than the rows asked for', screenRes.data, data => data.rows > 30 && data.text?.includes('AI_READ_MARKER_123'))

const outRes = await callTool('read_output', { tabId, maxLines: 50 })
expect('M4.7b: read_output sees ring buffer output', outRes.data?.text?.includes('AI_READ_MARKER_123'), true)

const deltaRes = await callTool('read_output', { tabId, afterSeq: outRes.data.nextSeq })
expect('M4.7c: incremental read_output after nextSeq does not repeat old lines', !deltaRes.data?.text?.includes('AI_READ_MARKER_123'), true)

const searchRes = await callTool('search_output', { tabId, pattern: 'AI_READ_MARKER_\\d+', isRegex: true, contextLines: 1 })
expect('M4.7d: search_output finds regex match with context', (searchRes.data?.matches?.length || 0) >= 1, true)

// M5.1: read-only tab blocks run_command
const blockedExec = await callTool('run_command', { tabId, command: 'echo SHOULD_NOT_RUN' })
expect('M5.1: run_command is refused on read-only tab', blockedExec.isError && /read-only/i.test(blockedExec.text), true)

// M5.2: grant write access -> red status bar -> run_command succeeds & no history pollution
await page.evaluate(`(() => {
  (${tools}).commandHistory().clear();
  (${ai}).setAccessFor(${firstPane}, 'write');
  return true;
})()`)
await sleep(700)

const writeBarInfo = JSON.parse(await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(e => e.textContent.includes('AI'));
  return JSON.stringify(el ? { text: el.textContent.trim(), cls: el.className, color: getComputedStyle(el).color } : null);
})()`))
expect('M5.2a: status bar switches to red .recording AI execute badge', writeBarInfo, x => x && x.cls.includes('recording') && /AI/.test(x.text))

const execRes = await callTool('run_command', { tabId, command: 'echo AI_EXEC_OK_999', quietMs: 400, timeoutMs: 8000 })
expect('M5.2b: run_command executes and returns settled output', execRes.data?.status === 'settled' && execRes.data?.output?.includes('AI_EXEC_OK_999'), true)

const historyPolluted = await page.evaluate(`(${tools}).commandHistory().entries().some(e => e.command.includes('AI_EXEC_OK_999'))`)
expect('M5.2c: AI run_command did NOT pollute personal command history', historyPolluted, false)

// M5.3: high-risk command triggers AiApproveModalComponent; Deny blocks execution
const riskyPromise = callTool('run_command', { tabId, command: 'rm -rf /tmp/tabby_ai_never_runs' })
const modalAppeared = await page.until(`!!document.querySelector('ngb-modal-window .alert-danger')`, 30, 150)
expect('M5.3a: high-risk command opens confirmation modal with red warning', modalAppeared, true)
await sleep(250)
await page.shot(`${shotDir}/m45-1-approve-modal.png`)

// Click Deny (btn-secondary)
await clickElement('ngb-modal-window button.btn-secondary')
const riskyResult = await riskyPromise
expect('M5.3b: denying modal rejects MCP run_command with error', riskyResult.isError && /denied by user/i.test(riskyResult.text), true)
const afterDenyScreen = await callTool('read_screen', { tabId, lines: 20 })
expect('M5.3c: denied high-risk command was NOT sent to terminal', !afterDenyScreen.data?.text?.includes('tabby_ai_never_runs'), true)

// M5.4: wait_for + send_key
const waitPromise = callTool('wait_for', { tabId, pattern: 'ASYNC_READY_77', timeoutMs: 6000 })
await sleep(300)
await page.evaluate(`(() => { (${firstPane}).sendInput('echo ASYNC_READY_77\\r'); return true; })()`)
const waitRes = await waitPromise
expect('M5.4a: wait_for matches asynchronous output', waitRes.data?.status === 'matched' && waitRes.data?.match === 'ASYNC_READY_77', true)

const keyRes = await callTool('send_key', { tabId, key: 'ctrl-c' })
expect('M5.4b: send_key sends ctrl-c cleanly', keyRes.data?.sent === true && keyRes.data?.key === 'ctrl-c', true)

// M5.5: Status bar emergency stop aborts in-flight wait_for, second click revokes access
const abortPromise = callTool('wait_for', { tabId, pattern: 'NEVER_APPEARS_XYZ', timeoutMs: 20000 })
await sleep(700)
await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(e => e.textContent.includes('AI'));
  if (el) el.setAttribute('data-ai-bar', '1');
  return !!el;
})()`)
await clickElement('status-bar .status-bar-item[data-ai-bar="1"]')
const abortRes = await abortPromise
expect('M5.5a: clicking status bar while busy aborts in-flight AI operation', abortRes.data?.status === 'aborted', true)

await sleep(700)
await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(e => e.textContent.includes('AI'));
  if (el) el.setAttribute('data-ai-bar', '2');
  return !!el;
})()`)
await clickElement('status-bar .status-bar-item[data-ai-bar="2"]')
await sleep(500)
const afterRevoke = await callTool('list_sessions')
expect('M5.5b: clicking status bar when idle revokes AI access', afterRevoke.data?.sessions, [])

// M5.6: Audit log captured actions including denied_by_user
const auditCount = await page.evaluate(`(() => {
  const list = (${ai}).auditEntries();
  return JSON.stringify({ count: list.length, hasDenied: list.some(x => x.outcome === 'denied_by_user'), hasSettled: list.some(x => x.outcome === 'settled') });
})()`)
expect('M5.6: AI audit log recorded settled & denied requests', auditCount, s => {
  const x = JSON.parse(s)
  return x.count >= 6 && x.hasDenied && x.hasSettled
})

// M5.7: Real stdio bridge script forwards initialize + list_sessions cleanly
await page.evaluate(`(() => { (${ai}).setAccessFor(${firstPane}, 'read'); return true; })()`)
await sleep(200)
const stdioInput = [
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } } }),
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_sessions', arguments: {} } }),
].join('\n') + '\n'
const stdioRun = spawnSync(process.execPath, [fileURLToPath(new URL('../../extras/tabby-mcp-stdio.mjs', import.meta.url))], {
  input: stdioInput,
  encoding: 'utf8',
  env: { ...process.env, TABBY_MCP_URL: mcpUrl, TABBY_MCP_TOKEN: serverInfo.token },
  timeout: 10000,
})
const stdioLines = (stdioRun.stdout || '').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
expect('M5.7: extras/tabby-mcp-stdio.mjs forwards initialize & list_sessions over stdio', stdioLines, lines =>
  lines.length === 2
  && lines[0].result?.serverInfo?.name === 'tabby-session-tools'
  && JSON.parse(lines[1].result?.content?.[0]?.text || '{}').sessions?.length === 1
)

// M5.8: requireAuth=false + defaultAccess='write' + approvalMode='never' + omitted tabId (auto-targets focused tab)
await page.evaluate(`(async () => {
  const t = (${tools});
  t.config.store.sessionTools.aiBridge.requireAuth = false;
  t.config.store.sessionTools.aiBridge.defaultAccess = 'write';
  t.config.store.sessionTools.aiBridge.approvalMode = 'never';
  // Reset per-tab override to null via new tab or verify defaultAccess works
  t.aiBridge.entries.get(${firstPane}).accessOverride = null;
  await t.config.save();
  await t.aiBridge.syncServer();
  return true;
})()`)
await sleep(400)

const noAuthResp = await fetch(mcpUrl, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'list_sessions', arguments: {} } }),
})
const noAuthJson = await noAuthResp.json()
const noAuthSessions = JSON.parse(noAuthJson.result?.content?.[0]?.text || '{}').sessions || []
expect('M5.8a: requireAuth=false accepts requests without Authorization header and defaultAccess=write exposes tabs', noAuthResp.status === 200 && noAuthSessions.length === 1 && noAuthSessions[0].access === 'write' && noAuthSessions[0].tabNumber === 1, true)

// Omit tabId + run a command that matches high-risk regex harmlessly via echo (never-ask mode skips modal)
const autoTargetResp = await fetch(mcpUrl, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'run_command', arguments: { command: 'echo "safe rm -rf marker"', quietMs: 400 } } }),
})
const autoTargetData = JSON.parse((await autoTargetResp.json()).result?.content?.[0]?.text || '{}')
expect('M5.8b: omitting tabId targets focused tab & approvalMode=never runs without modal', autoTargetData.status === 'settled' && autoTargetData.output?.includes('safe rm -rf marker'), true)

const snippetNoAuth = await page.evaluate(`(${ai}).clientConfigSnippet()`)
expect('M5.8c: clientConfigSnippet omits Authorization header when requireAuth=false', !snippetNoAuth.includes('Authorization'), true)

// M5.9: Open Settings -> Session tools -> AI section screenshot
await page.evaluate(`(() => {
  const btn = [...document.querySelectorAll('button.btn-tab-bar')].find(e => /cog|gear|settings/i.test(e.innerHTML) || /Settings|设置/.test(e.title || e.getAttribute('ng-reflect-ngb-tooltip') || ''));
  if (btn) btn.click();
  return !!btn;
})()`)
await sleep(700)
await page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.nav-link, button, a')].find(e => /Session tools|会话工具/.test(e.textContent || ''));
  if (item) item.click();
  return !!item;
})()`)
await sleep(600)
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /AI terminal bridge|AI 终端桥接/.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  return !!h;
})()`)
await sleep(400)
await page.shot(`${shotDir}/m45-2-ai-settings.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
