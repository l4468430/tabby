// The AI terminal bridge from a cold start: Tabby is started from a config.yaml with the bridge enabled
// on TABBY_TEST_COLD_PORT (18431), and its HTTP MCP server must be up on boot, before any terminal is
// opened and nothing in the interface touched.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const bridgePort = process.env.TABBY_TEST_COLD_PORT || '18431'
const page = await connect(port)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// Wait for app-root ready, do NOT touch any settings or open any terminal yet!
await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready); })()`, 60, 300)
await sleep(1200)

// 1. Immediately hit /health on cold boot — must already be running!
let health = null
for (let i = 0; i < 15; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${bridgePort}/health`)
    health = { status: r.status, body: await r.json() }
    break
  } catch {
    await sleep(300)
  }
}
expect('COLD-1: MCP server started automatically on cold boot without touching UI', health, { status: 200, body: { ok: true } })

// 2. Open a terminal tab only if none is open yet, then wait for session open and call list_sessions over HTTP
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  return true;
})()`)
await page.until(`!!document.querySelector('session-tools-compose-bar')`, 50, 300)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(500)

const listResp = await fetch(`http://127.0.0.1:${bridgePort}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sessions', arguments: {} } }),
})
const listData = JSON.parse((await listResp.json()).result?.content?.[0]?.text || '{}')
expect('COLD-2: MCP list_sessions sees the terminal right after cold boot', listData, d => d.sessions?.length >= 1 && d.sessions.every(s => s.access === 'write'))

// 3. Open Settings -> 会话工具 -> AI 终端桥接 and assert badge says 运行中 (NOT 已停止)
await page.evaluate(`(() => {
  const btn = [...document.querySelectorAll('button.btn-tab-bar')].find(e => /cog|gear|settings/i.test(e.innerHTML) || /Settings|设置/.test(e.title || e.getAttribute('ng-reflect-ngb-tooltip') || ''));
  if (btn) btn.click();
  return !!btn;
})()`)
await sleep(700)
await page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.nav-link, button, a')].find(e => /会话工具|Session tools/.test(e.textContent || ''));
  if (item) item.click();
  return !!item;
})()`)
await sleep(600)
const statusBadge = await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /AI 终端桥接|AI terminal bridge/.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  return h?.parentElement?.querySelector('.badge')?.textContent?.trim() || '';
})()`)
expect('COLD-3: Settings page displays 运行中 / Running on cold boot', /运行中|Running/.test(statusBadge), true)
await sleep(250)
await page.shot(`${shotDir}/cold-boot-ai-cn.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
