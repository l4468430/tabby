// Real mouse & keyboard check of the search of the settings (the box above the pages in the sidebar),
// with a care for what it does to the pages of the session tools: nothing is read before the box is
// gone into, every page is then rendered out of sight and done away with, a hit goes to its row.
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
// What the app says in its console from here on is kept
await page.evaluate(`(() => {
  window.__errors = [];
  const ce = console.error.bind(console);
  console.error = (...a) => { window.__errors.push(a.map(x => (x && x.stack) || String(x)).join(' ').slice(0, 300)); ce(...a) };
  window.addEventListener('unhandledrejection', e => window.__errors.push('unhandled: ' + ((e.reason && e.reason.stack) || String(e.reason)).slice(0, 300)));
  window.addEventListener('error', e => window.__errors.push('error: ' + e.message));
  return true;
})()`)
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
const BOX = `${S}.querySelector('.settings-search-box input')`
const center = expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
const mouse = async (r, pressed, released) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  if (pressed) await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  if (released) await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}
const click = async (expr, wait = 350) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await mouse(r, true, true)
  await sleep(wait)
  return r
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(70)
  }
}
const key = async (k, code, vk, modifiers = 0, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
const view = () => page.evaluate(`(() => {
  const s = ${S}; const c = ng.getComponent(s); const box = s.querySelector('.settings-search-box input');
  return {
    open: !!s, shown: c?.shownPageId ?? null, value: box?.value ?? null, placeholder: box?.getAttribute('placeholder') ?? null,
    focusInBox: document.activeElement === box,
    indexing: c?.searchIndexing, upToDate: c?.settingsSearch?.upToDate, entries: c?.settingsSearch?.entries?.length ?? null,
    pagesOfTheSidebar: s.querySelectorAll('ul.nav-pills > li:not(.settings-search) a.nav-link').length,
    searching: !!s.querySelector('ul.nav-pills.searching'),
    results: [...s.querySelectorAll('.settings-search-result')].map(li => ({ title: li.querySelector('.settings-search-title').textContent.trim(), marked: [...li.querySelectorAll('.settings-search-title .marked')].map(e => e.textContent), path: li.querySelector('.settings-search-path').textContent.replace(/\\s+/g, ' ').trim(), description: li.getAttribute('title') || '', active: li.classList.contains('active') })),
    emptyText: s.querySelector('.settings-search-empty')?.textContent.trim() || '', clearShown: !!s.querySelector('.settings-search-clear'),
    hostChildren: (s.querySelector('.settings-search-host')?.children.length) ?? null,
    hitRows: [...s.querySelectorAll('.tab-content > .tab-pane.active .form-line.settings-search-hit')].map(r => ({ title: r.querySelector('.title')?.textContent.trim() || '', focusInside: r.contains(document.activeElement), focused: document.activeElement?.tagName + (document.activeElement?.type ? ':' + document.activeElement.type : '') })),
  };
})()`)
const errors = () => page.evaluate(`window.__errors`)
const resultAt = index => `${S}.querySelectorAll('.settings-search-result')[${index}]`
// Types a word for real, character by character, and tells whether the box kept the focus after each one
const typeKeepingFocus = async word => {
  const kept = []
  for (const ch of word) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(120)
    kept.push(await page.evaluate(`document.activeElement === ${BOX}`))
  }
  await sleep(500)
  return kept
}

// ------------------------------------------------------------ the box is there, nothing read yet
const gearIdx = await page.evaluate(`[...document.querySelectorAll('button.btn-tab-bar')].findIndex(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`)
await click(`document.querySelectorAll('button.btn-tab-bar')[${gearIdx}]`, 1200)
await page.until(`!!document.querySelector('settings-tab .settings-search-box input')`, 30, 150)
await sleep(600)
let v = await view()
expect('SS-1: the sidebar has the search box above the pages, in the language of the interface, while the pages are listed', v, x =>
  x.open && x.placeholder === '搜索设置…' && x.value === '' && x.pagesOfTheSidebar >= 8 && !x.searching && !x.clearShown)
expect('SS-2: nothing was read for the search before the box is gone into', v, x => x.upToDate === false && x.entries === null && x.indexing === false)

// ------------------------------------------------------------ gone into: every page read out of sight
await click(BOX)
await sleep(250)
const during = await view()
expect('SS-3: going into the box starts reading the pages', during.indexing === true || during.upToDate === true, true)
await page.until(`ng.getComponent(${S}).settingsSearch.upToDate === true`, 150, 200)
await sleep(500)
v = await view()
expect('SS-4: the pages were read: many rows, the reading over', v, x => x.upToDate === true && x.indexing === false && x.entries > 100)
expect('SS-5: and nothing of them is left rendered out of sight', v.hostChildren, 0)
expect('SS-6: the page shown did not change while they were read', v.shown, 'application')
expect('SS-7: and the app said nothing in its console about it', await errors(), list => Array.isArray(list) && list.length === 0)
await page.shot(`${shotDir}/ss-01-settings.png`)

// ------------------------------------------------------------ typing, character by character
const kept = await typeKeepingFocus('快捷命令')
v = await view()
console.log('        results for 快捷命令:', JSON.stringify(v.results.map(r => r.title + ' @ ' + r.path).slice(0, 6)))
expect('SS-8: typed character by character, the box keeps the focus all along and holds what was typed', { kept, value: v.value }, x => x.kept.every(Boolean) && x.value === '快捷命令')
// How well a result says the word: 3 in its title (marked there), 2 under a heading that says it, 1 in what it says of itself
const saysIt = (r, word) => r.title.includes(word) ? 3 : r.path.includes(word) ? 2 : r.description.includes(word) ? 1 : 0
expect('SS-9: while something is looked for, the results stand where the pages do', v, x => x.searching && x.clearShown && x.results.length >= 1 && !x.emptyText)
expect('SS-10: every result says its page and the heading it stands under, and the word looked for somewhere: its title, its heading or its description', v.results, list => list.every(r => r.path.length > 0 && saysIt(r, '快捷命令') > 0))
expect('SS-11: the word looked for is marked in a title that says it, and only there', v.results, list => list.every(r => (r.marked.includes('快捷命令')) === r.title.includes('快捷命令')))
const ranks = v.results.map(r => saysIt(r, '快捷命令'))
expect('SS-11b: the best said come first: titles that say it, then rows under a heading that says it, then the rest', ranks, list => list[0] === 3 && list.every((rank, i) => i === 0 || list[i - 1] >= rank))
expect('SS-12: among them are rows of the session tools page', v.results.filter(r => r.path.startsWith('会话工具')).length, n => n >= 1)
expect('SS-13: the first result is the one chosen', v.results[0].active, true)
await page.shot(`${shotDir}/ss-02-results.png`)

// ------------------------------------------------------------ a real click on a result goes to its row
await click(resultAt(0), 900)
v = await view()
expect('SS-14: a real click on a result shows its page: the session tools page', v.shown, 'session-tools')
expect('SS-15: and points its row out on the page, with the keyboard in its first control', v.hitRows, rows => rows.length === 1 && rows[0].title.includes('快捷命令') && rows[0].focusInside)
expect('SS-16: the box keeps what was looked for, and the results stay', { value: v.value, results: v.results.length }, x => x.value === '快捷命令' && x.results >= 1)
await page.shot(`${shotDir}/ss-03-row-pointed-out.png`)
await sleep(2800)
expect('SS-17: the pointing out ends by itself', (await view()).hitRows.length, 0)

// ------------------------------------------------------------ what is set in each profile, on no page of the settings
/** What the interface says for a text */
const said = id => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)})`)
const searchFor = async word => {
  await click(BOX)
  await page.evaluate(`(() => { const b = ${BOX}; b.select(); return true })()`)
  await typeKeepingFocus(word)
  return view()
}
v = await searchFor('波特率')
console.log('        results for 波特率:', JSON.stringify(v.results.map(r => r.title + ' @ ' + r.path).slice(0, 6)))
// said in the language of the interface: the page of the profiles, as its sidebar names it, and the kind of connection
const serialName = await said('Serial')
const serialPath = `${await page.evaluate(`ng.getComponent(${S}).searchPages().find(p => p.id === 'profiles').title`)} › ${serialName}`
// the row of the rate first, and nothing but rows of the same kind of connection that say the word, in their title or under it
expect('SS-18: the baud rate, set in each serial profile and on no page of the settings, is found first among what a serial connection has set in it', v.results, list => list.length >= 1 && list[0].title === '波特率' && list[0].marked.includes('波特率') && list[0].path === serialPath && list.every(r => r.path === serialPath && (r.title.includes('波特率') || r.description.includes('波特率'))))
await click(resultAt(0), 900)
v = await view()
expect('SS-18a: going to it shows the page of the profiles, where each serial profile is edited, and points no row out', v, x => x.shown === 'profiles' && x.hitRows.length === 0)
await page.shot(`${shotDir}/ss-03b-profiles-page.png`)
// the editor of a serial profile keeps its rows on several tabs: read on all of them
const parity = await said('Parity')
v = await searchFor(parity)
expect('SS-18b: and so is the parity, from another tab of the same editor', v.results, list => list.some(r => r.title === parity && r.path === serialPath))
const ofSerial = await page.evaluate(`ng.getComponent(${S}).settingsSearch.entries.filter(e => e.pageId === 'profiles' && e.section === ${JSON.stringify(serialName)}).map(e => e.title)`)
const serialTitles = [await said('Connection'), await said('Device'), '波特率', await said('Share on the network'), await said('Data bits'), await said('Stop bits'), parity, await said('Slow feed')]
expect('SS-18c: what was read of the serial connection is its editor as it stands: the connection, the device, the rate and the sharing on one tab, and the line settings on another', ofSerial, list => serialTitles.every(title => list.includes(title)))
const sshName = await said('SSH')
expect('SS-18d: what other kinds of connection have set in them is read the same way, under their own names', await page.evaluate(`ng.getComponent(${S}).settingsSearch.entries.filter(e => e.pageId === 'profiles').map(e => e.section)`), list => [...new Set(list)].length >= 2 && list.includes(sshName))

// ------------------------------------------------------------ a word no setting says
const nothingSays = 'zzqqxx'
v = await searchFor(nothingSays)
expect('SS-18e: a word no setting says lists nothing and says so', v, x => x.value === nothingSays && x.results.length === 0 && x.emptyText === '没有匹配的设置')

// ------------------------------------------------------------ cleared by its button
await click(`${S}.querySelector('.settings-search-clear')`, 400)
v = await view()
expect('SS-19: the clear button empties the box, takes the results away and lists the pages again', v, x => x.value === '' && x.results.length === 0 && !x.searching && !x.clearShown && x.pagesOfTheSidebar >= 8)

// ------------------------------------------------------------ the keyboard
await click(BOX)
await typeText('日志')
await sleep(500)
v = await view()
console.log('        results for 日志:', JSON.stringify(v.results.map(r => r.title + ' @ ' + r.path).slice(0, 5)))
expect('SS-20: a word many rows say lists them, the first chosen', v.results.length >= 3 && v.results[0].active, true)
await key('ArrowDown', 'ArrowDown', 40)
v = await view()
expect('SS-21: the down arrow chooses the next result', v.results.map(r => r.active), list => list.length >= 2 && !list[0] && list[1])
await key('ArrowUp', 'ArrowUp', 38)
expect('SS-22: the up arrow comes back to the first, the focus still in the box', await view(), x => x.results[0].active && x.focusInBox)
await key('ArrowDown', 'ArrowDown', 40)
const chosen = (await view()).results.findIndex(r => r.active)
await key('Enter', 'Enter', 13, 0, String.fromCharCode(13))
await sleep(900)
v = await view()
expect('SS-23: Enter goes to the result chosen: its page is shown and its row pointed out, the keyboard in its first control', { shown: v.shown, rows: v.hitRows, chosenTitle: v.results[chosen]?.title }, x =>
  x.shown !== 'application' && x.rows.length === 1 && x.rows[0].title === x.chosenTitle && x.rows[0].focusInside)
await page.shot(`${shotDir}/ss-04-enter.png`)

await click(BOX)
await key('Escape', 'Escape', 27)
v = await view()
expect('SS-24: Escape empties the box first, and goes on in it', v, x => x.value === '' && x.results.length === 0 && x.focusInBox)
await key('Escape', 'Escape', 27)
expect('SS-25: Escape in the empty box leaves it', await view(), x => x.focusInBox === false)

// ------------------------------------------------------------ a row of the page that stands in the settings themselves
await click(BOX)
await typeText('语言')
await sleep(500)
v = await view()
expect('SS-26: a row of the application page is found, and comes first', v.results.slice(0, 1), list => list.length === 1 && list[0].path.startsWith('应用') && list[0].title === '语言')
await key('Enter', 'Enter', 13, 0, String.fromCharCode(13))
await sleep(900)
v = await view()
expect('SS-27: going to it from another page shows the application page and points the row out', { shown: v.shown, rows: v.hitRows }, x => x.shown === 'application' && x.rows.length === 1 && x.rows[0].title === '语言' && x.rows[0].focusInside)
await page.shot(`${shotDir}/ss-05-language-row.png`)

// ------------------------------------------------------------ read anew once a setting has changed
await page.evaluate(`(async () => { const c = ng.getComponent(document.querySelector('app-root')).config; await c.save(); return true })()`)
await sleep(400)
const savedErrors = await errors()
expect('SS-28: once a setting was saved, what was read is held to be out of date', await view(), x => x.upToDate === false && x.entries > 100)
await click(BOX)
await page.until(`ng.getComponent(${S}).settingsSearch.upToDate === true`, 150, 200)
await sleep(400)
v = await view()
expect('SS-29: and going into the box again reads the pages anew, leaving nothing rendered', v, x => x.upToDate === true && x.indexing === false && x.entries > 100 && x.hostChildren === 0)
expect('SS-29b: the reading anew says nothing in the console beyond what saving a setting already said', await errors(), list => JSON.stringify(list) === JSON.stringify(savedErrors))
// the box still holds what was looked for before: taken off with Ctrl+A typed for real, then the word
await key('a', 'KeyA', 65, 2)
await typeText('触发')
await sleep(500)
v = await view()
console.log('        results for 触发:', JSON.stringify(v.results.map(r => r.title + ' @ ' + r.path).slice(0, 5)))
expect('SS-30: the search goes on working after the reading anew', { value: v.value, ok: v.results.length > 0 && v.results.every(r => saysIt(r, '触发') > 0) && v.results.some(r => r.path.startsWith('会话工具')) }, x => x.value === '触发' && x.ok)

// ------------------------------------------------------------ what was said in the console all along
const all = await errors()
// The SSH plugin reads its config file again when a setting is saved, and says so when there is none
const own = all.filter(e => !/Error reading SSH config file/.test(e))
console.log('        console, all along:', JSON.stringify(all))
expect('SS-31: the app said nothing in the console that came from the search', own, list => Array.isArray(list) && list.length === 0)
expect('SS-32: what it did say is the SSH plugin missing its config file once a setting was saved, which it says without the search too', all.filter(e => /Error reading SSH config file/.test(e)).length === savedErrors.filter(e => /Error reading SSH config file/.test(e)).length, true)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
