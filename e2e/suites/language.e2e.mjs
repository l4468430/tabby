// The language the interface comes up in: TABBY_EXPECT_LANG says which is meant, the system's own
// when none is chosen and the one the config names otherwise. Run once without TABBY_TEST_LANG, for the
// system's own, and once with it, as e2e/regress.mjs does.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const expected = process.env.TABBY_EXPECT_LANG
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
await sleep(1500)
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

const seen = await page.evaluate(`(() => {
  const tools = ng.getComponent(document.querySelector('session-tools-compose-bar')).tools;
  const root = ng.getComponent(document.querySelector('app-root'));
  const tips = [...document.querySelectorAll('button.btn-tab-bar')].map(b => b.getAttribute('ng-reflect-ngb-tooltip') || '').filter(Boolean);
  const language = root.config.store.language ?? null;
  // what the app says for one and the same word: read off its translations, which follow the language in use
  const said = { settings: tools.translate.instant('Settings'), newTerminal: tools.translate.instant('New terminal'), log: tools.translate.instant('Log') };
  return { said, chosen: language, tips, status: [...document.querySelectorAll('status-bar .status-bar-item')].map(i => i.textContent.replace(/\\s+/g, ' ').trim()).slice(0, 4) };
})()`)
console.log('        seen:', JSON.stringify(seen))
const words = { 'zh-CN': ['设置', '新终端', '日志'], 'zh-TW': ['設定', '新終端', '日誌'], 'en-US': ['Settings', 'New terminal', 'Log'] }[expected]
expect(`LANG-1: with ${expected === 'zh-CN' && !seen.chosen ? 'no language chosen' : 'the language ' + seen.chosen}, the app speaks ${expected}`, seen.said, s => s.settings === words[0] && s.newTerminal === words[1] && s.log === words[2])
expect('LANG-2: the toolbar and the status bar say it too, and nothing is left in another language', { tips: seen.tips, status: seen.status, englishLeft: [...seen.tips, ...seen.status].some(t => ['Settings', 'New terminal', 'Log'].includes(t.replace(/^○ /, ''))) }, v =>
  v.tips.includes(words[0]) && v.tips.includes(words[1]) && v.status.some(s => s.endsWith(words[2])) && (expected === 'en-US' || !v.englishLeft))
await page.shot(`${shotDir}/lang-${expected}.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
