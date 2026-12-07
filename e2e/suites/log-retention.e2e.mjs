// The retention of the logs. A log older than the setting keeps is removed when the app starts, and
// from the settings when asked for; a file that is no log stays, and so does the file a logger is
// writing, however old it looks. The directory of the logs is laid out before the instance starts
// (e2e/regress.mjs, its "beforeStart"): by hand, lay it out so first. Real mouse and keyboard.
import { existsSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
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
await page.evaluate(`(async () => {
  const root = ng.getComponent(document.querySelector('app-root'));
  if (!document.querySelector('session-tools-compose-bar')) {
    const btn = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || '')) || root.leftToolbarButtons?.[0];
    if (btn?.run) await btn.run();
  }
  return true;
})()`)
await page.until(`(() => { const el = document.querySelector('session-tools-compose-bar'); const tab = el && ng.getComponent(el).tab; return !!(tab && tab.session && tab.session.open); })()`, 60, 300)
await sleep(1000)

const BAR = `document.querySelector('session-tools-compose-bar')`
const TAB = `ng.getComponent(${BAR}).tab`
const TOOLS = `ng.getComponent(${BAR}).tools`
const said = (id, params) => page.evaluate(`ng.getComponent(${BAR}).tools.translate.instant(${JSON.stringify(id)}, ${JSON.stringify(params ?? {})})`)
// where the logs of this instance go, as its setting says
const directory = await page.evaluate(`${TOOLS}.tools.log.directory`)
const file = name => join(directory, name)
/** A file as last written so many days ago */
const daysOld = (name, days, text = 'a line of log\n') => {
  writeFileSync(file(name), text)
  const then = new Date(Date.now() - days * 86_400_000)
  utimesSync(file(name), then, then)
}
const DAY = 86_400_000

// ------------------------------------------------------------ at the app's start
let gone = false
for (let i = 0; i < 50 && !gone; i++) {
  gone = !existsSync(file('at-start-old.log'))
  if (!gone) await sleep(300)
}
expect('LR-1: a log older than the 30 days kept was removed as the app started', gone, true)
expect('LR-2: one written today stayed, and so did a file that is no log however old', [existsSync(file('at-start-new.log')), existsSync(file('at-start-old.txt'))], [true, true])
expect('LR-3: one under a subdirectory was removed too, the subdirectory staying', [existsSync(file('sub/at-start-old.log')), existsSync(file('sub'))], [false, true])

// ------------------------------------------------------------ a logger at work: its file stays however old it looks
await page.evaluate(`(() => { ${TOOLS}.startLogging(${TAB}); return true })()`)
const written = await page.until(`(() => { const f = ${TOOLS}.getLogFilePath(${TAB}); return !!f })()`, 30, 200)
const logFile = await page.evaluate(`${TOOLS}.getLogFilePath(${TAB})`)
expect('LR-4: logging started for the terminal: it writes a file in the directory', [written, existsSync(logFile), logFile.startsWith(directory)], ([on, there]) => on === true && there === true)
const madeOld = new Date(Date.now() - 100 * DAY)
utimesSync(logFile, madeOld, madeOld)
daysOld('made-old.log', 31)
daysOld('made-new.log', 1)
daysOld('made-old.txt', 400)
const sizeBefore = statSync(logFile).size

// ------------------------------------------------------------ the row of the setting, and its button
const S = `document.querySelector('settings-tab')`
const PANE = `${S}.querySelector('.tab-content > .tab-pane.active')`
const PAGE = `${PANE}.querySelector('.content-box')`
const word = id => page.evaluate(`ng.getComponent(${BAR}).tools.translate.instant(${JSON.stringify(id)})`)
const center = expr => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
const mouse = async (r, pressed = true, released = true) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  if (pressed) await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  if (released) await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}
const click = async (expr, wait = 350) => {
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr}`)
  await mouse(r)
  await sleep(wait)
}
const key = async (k, code, vk, modifiers = 0) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
const gear = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => /设置|設置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`
await page.until(`!!(${gear})`, 40, 250)
await click(gear, 1200)
await page.until(`!!document.querySelector('settings-tab')`, 30, 150)
await sleep(500)
const toolsWord = await word('Session tools')
const toolsLink = `[...document.querySelectorAll('settings-tab ul.nav-pills a.nav-link')].find(a => a.textContent.trim() === ${JSON.stringify(toolsWord)})`
await page.until(`!!(${toolsLink})`, 30, 200)
await click(toolsLink, 900)
await page.until(`!!(${PAGE})`, 30, 200)
await sleep(500)
const retentionWord = await word('Keep logs for')
const ROW = `[...${PAGE}.querySelectorAll('.form-line')].find(l => l.querySelector('.title')?.textContent.trim() === ${JSON.stringify(retentionWord)})`
await page.until(`!!((${ROW})?.querySelector('button'))`, 30, 200)
const INPUT = `(${ROW}).querySelector('input[type="number"]')`
const BUTTON = `(${ROW}).querySelector('button')`
const ROWSTATE = `(() => { const r = ${ROW}; const i = r.querySelector('input[type="number"]'); const b = r.querySelector('button'); return { days: i.value, unit: r.querySelector('.input-group-text')?.textContent.trim(), button: b.textContent.trim(), enabled: !b.disabled } })()`
let v = await page.evaluate(ROWSTATE)
expect('LR-5: the setting says how long logs are kept, 30 days here, with a button to remove the old ones now', [v, [await word('days'), await word('Remove old logs now')]], ([s, [unit, button]]) => s.days === '30' && s.unit === unit && s.button === button && s.enabled === true)

/** Waits for the app to say `text` in a notice */
const notice = async text => {
  await page.shot(`${shotDir}/log-retention-row.png`)
  for (let i = 0; i < 40; i++) {
    const shown = await page.evaluate(`[...document.querySelectorAll('.toast')].map(t => t.textContent.replace(/\\s+/g, ' ').trim())`)
    if (shown.some(t => t.includes(text))) return shown
    await sleep(150)
  }
  return page.evaluate(`[...document.querySelectorAll('.toast')].map(t => t.textContent.replace(/\\s+/g, ' ').trim())`)
}
await click(BUTTON, 500)
const removedOne = await said('Removed {count} old logs', { count: 1 })
expect('LR-6: the button clicked for real, the app says that one old log went', await notice(removedOne), list => list.some(t => t.includes(removedOne)))
expect('LR-7: the log older than 30 days is gone; one a day old, and a file that is no log, stay', [existsSync(file('made-old.log')), existsSync(file('made-new.log')), existsSync(file('made-old.txt'))], [false, true, true])
expect('LR-8: and the file the logger is writing stayed, though it looks 100 days old', existsSync(logFile), true)

// ------------------------------------------------------------ typed for real: 0 keeps them all
await click(INPUT, 200)
await key('a', 'KeyA', 65, 2)
await page.type('0')
await sleep(700)
v = await page.evaluate(ROWSTATE)
expect('LR-9: typed as 0 for real, the setting is saved so, and the button gives way: logs are kept for good', [v, await page.evaluate(`${TOOLS}.tools.log.retentionDays`)], ([s, saved]) => s.days === '0' && s.enabled === false && saved === 0)
await click(INPUT, 200)
await key('a', 'KeyA', 65, 2)
await page.type('1')
await sleep(700)
v = await page.evaluate(ROWSTATE)
expect('LR-10: typed as 1, the button is back', [v, await page.evaluate(`${TOOLS}.tools.log.retentionDays`)], ([s, saved]) => s.days === '1' && s.enabled === true && saved === 1)
await click(BUTTON, 500)
expect('LR-11: and a log a day and a moment old is old enough now: it goes, and the app says so', [existsSync(file('made-new.log')), await notice(removedOne)], ([there, list]) => there === false && list.some(t => t.includes(removedOne)))
await click(BUTTON, 500)
expect('LR-12: asked again with nothing that old, it says there is none', await notice(await said('No log is older than {days} days', { days: 1 })), list => list.length > 0)

// ------------------------------------------------------------ the logger goes on writing to the file it kept
await click(`document.querySelector('tab-header')`, 700)
await page.focusTerminal()
await page.type('echo RETENTION_STILL_LOGGING')
await page.enter()
await sleep(1500)
expect('LR-13: the logger kept its file open: what the terminal printed since is in it', statSync(logFile).size, size => size > sizeBefore)
expect('LR-14: and the directory holds what was kept, no more and no less', readdirSync(directory).sort(), ['at-start-new.log', 'at-start-old.txt', 'made-old.txt', 'sub', basename(logFile)].sort())
await page.shot(`${shotDir}/log-retention.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
