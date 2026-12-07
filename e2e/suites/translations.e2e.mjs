// A Chinese catalog in a running app (TABBY_TEST_LANG says which, zh-CN by default): one string
// that does not compile keeps the whole catalog from loading, and the app stays in English; and a
// string the catalog lacks is shown in English. So: the catalog loads, and every row of the settings
// says its title and its description in Chinese.
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const lang = process.env.TABBY_TEST_LANG || 'zh-CN'
const page = await connect(port)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// a text is said in Chinese when it has a Chinese character in it
const hasChinese = text => /\p{Script=Han}/u.test(text)

for (let i = 0; i < 80; i++) {
  const ok = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (ok) break
  await sleep(300)
}
await sleep(800)
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端|新增終端機/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  return true;
})()`)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(1500)

// the catalog loads: names every page of the settings and every button of the toolbar has are said in Chinese
const NAMES = ['Settings', 'New terminal', 'Profiles & connections', 'Application', 'Appearance', 'Hotkeys', 'Color scheme', 'Plugins', 'Quick commands']
const said = await page.evaluate(`(() => { const t = ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate; return ${JSON.stringify(NAMES)}.map(id => [id, t.instant(id)]) })()`)
console.log('        as the app says them:', JSON.stringify(said))
expect(`I18N-1 (${lang}): the catalog loads, and the app speaks Chinese`, said, list => list.length === NAMES.length && list.every(([id, text]) => text !== id && hasChinese(text)))

// a string with a placeholder is said in Chinese, with what is put in it and nothing else in its place
const WITH_PLACEHOLDER = [
  ['No files match the filter "{filterText}"', { filterText: 'usb' }, 'usb'],
  ['Open {count} profiles?', { count: 7 }, '7'],
  ['Saved to {path}', { path: 'C:/tmp' }, 'C:/tmp'],
]
const filled = await page.evaluate(`(() => { const t = ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate; return ${JSON.stringify(WITH_PLACEHOLDER)}.map(([id, params]) => [id, t.instant(id, params)]) })()`)
expect(`I18N-2 (${lang}): a string with a placeholder is said in Chinese, with what is put in it`, filled, list => list.length === WITH_PLACEHOLDER.length && list.every(([id, text], i) => text !== id && hasChinese(text) && text.includes(WITH_PLACEHOLDER[i][2]) && !text.includes('undefined')))

// every row of the settings, read for the search of the settings
// the settings button is told by the word for "Settings" in the language of the interface, exactly:
// in Traditional Chinese that word is also the beginning of the name of the profiles button
const settingsWord = await page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant('Settings')`)
const gearIdx = await page.evaluate(`[...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === ${JSON.stringify(settingsWord)})`)
const r = await page.evaluate(`(() => { const el = document.querySelectorAll('button.btn-tab-bar')[${gearIdx}]; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
await page.until(`!!document.querySelector('settings-tab .settings-search-box input')`, 30, 150)
await sleep(600)
const box = await page.evaluate(`(() => { const el = document.querySelector('settings-tab .settings-search-box input'); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
await page.until(`ng.getComponent(document.querySelector('settings-tab')).settingsSearch.upToDate === true`, 150, 200)
await sleep(400)
const rows = await page.evaluate(`ng.getComponent(document.querySelector('settings-tab')).settingsSearch.entries.filter(e => e.kind === 'setting').map(e => ({ page: e.pageId, title: e.title, description: e.description }))`)
// names that are the same in every language
const same = ['Shell', 'SSH', 'SFTP', 'ConPTY', 'GPU', 'Fluent', 'CSS', 'Xshell', 'MCP', 'Tabby', 'Alt', 'Ctrl', 'Shift', 'WinSCP', 'Agent', 'X11', 'Sixel', 'Bracketed', 'Option', 'Meta', 'Meta 键', 'RTS / CTS', 'XON', 'XOFF', 'Xany']
const isChinese = text => !text || hasChinese(text) || same.some(name => text === name)
const english = rows.filter(row => !isChinese(row.title) || !isChinese(row.description))
console.log(`        ${rows.length} rows of settings read`)
expect(`I18N-3 (${lang}): every row of the settings says its title and its description in Chinese`, english.map(row => `${row.page}: ${row.title} // ${row.description}`), list => list.length === 0)

// a picture of some of it: the search of the settings leads to a row by its translated name
const word = await page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant('Desktop notifications')`)
const again = await page.evaluate(`(() => { const el = document.querySelector('settings-tab .settings-search-box input'); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: again.x, y: again.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: again.x, y: again.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: again.x, y: again.y, button: 'left', clickCount: 1 })
for (const ch of word) {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
  await sleep(60)
}
await sleep(500)
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: String.fromCharCode(13) })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await sleep(1200)
await page.shot(`${shotDir}/translations-${lang}.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
