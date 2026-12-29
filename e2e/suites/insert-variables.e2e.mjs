// The variables a log file name may hold, and the tokens of a timestamp's format, are offered under
// their inputs as small buttons: one clicked for real is put where the caret is, in place of what is
// selected, the setting follows, and its tip says what it gives. Real mouse and keyboard.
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
await sleep(1200)

const S = `document.querySelector('settings-tab')`
const PANE = `${S}.querySelector('.tab-content > .tab-pane.active')`
const PAGE = `${PANE}.querySelector('.content-box')`
const word = id => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)})`)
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
  return r
}
const key = async (k, code, vk, modifiers = 0) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
// ------------------------------------------------------------ the page of the session tools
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

// ------------------------------------------------------------ with the log on, the name of its file is asked for
const nameWord = await word('Log file name')
const nameLine = `[...${PAGE}.querySelectorAll('.form-line')].find(l => l.querySelector('.title')?.textContent.trim() === ${JSON.stringify(nameWord)})`
// the page is drawn a moment after it is chosen
await page.until(`!!(${nameLine}?.querySelector('input[type="text"]'))`, 30, 200)
await sleep(400)
const nameInput = `${nameLine}.querySelector('input[type="text"]')`
// the buttons offered under an input, in the order they are shown
const chips = line => page.evaluate(`[...(${line}).querySelectorAll('button.font-monospace')].map(b => b.textContent.trim())`)
const state = () => page.evaluate(`(() => { const i = ${nameInput}; const c = ng.getComponent(${PAGE}); return { value: i.value, caret: i.selectionStart, end: i.selectionEnd, focused: document.activeElement === i, setting: c.cfg.log.fileNamePattern, preview: ${nameLine}.querySelector('code')?.textContent.trim() ?? null } })()`)

let v = await state()
const chipsShown = await chips(nameLine)
const variablesWord = await word('Variables')
const xshellWord = await word('Xshell style')
const labels = await page.evaluate(`[...(${nameLine}).querySelectorAll('.d-flex span.text-muted')].map(s => s.textContent.trim())`)
expect('IV-1: under the file name, every variable it may hold is offered, and what Xshell writes for the same', [chipsShown, labels], ([c, l]) => JSON.stringify(c.slice(0, 14)) === JSON.stringify(['{name}', '{type}', '{host}', '{user}', '{port}', '{date}', '{time}', '{year}', '{month}', '{day}', '{hour}', '{minute}', '{second}', '{millisecond}']) && JSON.stringify(c.slice(14)) === JSON.stringify(['%n', '%Y', '%m', '%d', '%H', '%M', '%S', '%L']) && JSON.stringify(l) === JSON.stringify([variablesWord, xshellWord]))
expect('IV-2: the name starts as it is set, with the input to itself', v, s => typeof s.value === 'string' && s.setting === s.value && s.preview !== null)
const chip = (line, text) => `[...(${line}).querySelectorAll('button.font-monospace')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`

// ------------------------------------------------------------ put where the caret is
await click(nameInput, 200)
await key('Home', 'Home', 36)
const before = v.value
await click(chip(nameLine, '{host}'), 500)
v = await state()
expect('IV-3: clicked with the caret at the start, a variable is put there, and the caret is left after it', v, s => s.value === '{host}' + before && s.caret === 6 && s.end === 6 && s.focused === true)
expect('IV-4: the setting follows, as if it were typed', v.setting, '{host}' + before)
await key('End', 'End', 35)
await click(chip(nameLine, '{time}'), 500)
v = await state()
expect('IV-5: and at the end, there', v, s => s.value === '{host}' + before + '{time}' && s.caret === s.value.length && s.setting === s.value)

// ------------------------------------------------------------ in place of what is selected
await key('a', 'KeyA', 65, 2)
await click(chip(nameLine, '{type}'), 500)
v = await state()
expect('IV-6: with all of it selected, the variable takes the place of the selection', v, s => s.value === '{type}' && s.setting === '{type}')
expect('IV-7: and the result under it shows what it gives: the type of the sample session', v.preview, p => /[\\/]ssh\.log$/.test(p))
await click(chip(nameLine, '%n'), 500)
v = await state()
expect('IV-8: Xshell\'s %n is put at the caret too, and gives the name of the sample session', [v.value, v.preview], ([value, preview]) => value === '{type}%n' && /sshMy server\.log$/.test(preview))

// ------------------------------------------------------------ the tip on a variable
/** What the interface says for a text with its parameters */
const said = (id, params) => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)}, ${JSON.stringify(params)})`)
// the tip comes when the pointer goes onto a button from outside it: so it is taken off first, whatever chip was just clicked
const tipOn = async expr => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 })
  await page.until(`!document.querySelector('.tooltip.show')`, 20, 150)
  const r = await center(expr)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.until(`!!document.querySelector('.tooltip.show .tooltip-inner')`, 20, 150)
  const text = await page.evaluate(`document.querySelector('.tooltip.show .tooltip-inner')?.textContent.trim() ?? null`)
  // the pointer taken off, and the tip gone before the next one
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 })
  await page.until(`!document.querySelector('.tooltip.show')`, 20, 150)
  return text
}
const tipOf = sample => said('Put where the caret is. In the result above it is {sample}', { sample })
expect('IV-9: the tip on a variable says what it gives for the sample session', [[await tipOn(chip(nameLine, '{name}')), await tipOn(chip(nameLine, '{date}')), await tipOn(chip(nameLine, '%n'))], await Promise.all([tipOf('My server'), tipOf('20261129'), tipOf('My server')])], ([tips, said]) => JSON.stringify(tips) === JSON.stringify(said))

// ------------------------------------------------------------ the format of the timestamp
const formatWord = await word('Format')
const formatLine = `[...${PAGE}.querySelectorAll('.form-line')].find(l => l.querySelector('.title')?.textContent.trim() === ${JSON.stringify(formatWord)})`
const formatInput = `${formatLine}.querySelector('input[type="text"]')`
const formatChips = await chips(formatLine)
const formatLabels = await page.evaluate(`[...(${formatLine}).querySelectorAll('.d-flex span.text-muted')].map(s => s.textContent.trim())`)
const tokensWord = await word('Tokens')
expect('IV-10: under the format, its tokens are offered, and the date tokens as Xshell writes them', [formatChips, formatLabels], ([c, l]) => JSON.stringify(c.slice(0, 9)) === JSON.stringify(['YYYY', 'YY', 'MM', 'DD', 'HH', 'hh', 'mm', 'ss', 'SSS']) && JSON.stringify(c.slice(9)) === JSON.stringify(['%Y', '%y', '%m', '%d', '%H', '%I', '%M', '%S', '%L']) && JSON.stringify(l) === JSON.stringify([tokensWord, xshellWord]))
const formatBefore = await page.evaluate(`(${formatInput}).value`)
await click(formatInput, 200)
await key('Home', 'Home', 36)
await click(chip(formatLine, 'YYYY'), 500)
const formatAfter = await page.evaluate(`(() => { const i = ${formatInput}; const c = ng.getComponent(${PAGE}); return { value: i.value, caret: i.selectionStart, setting: c.cfg.timestamp.format, preview: ${formatLine}.querySelector('code')?.textContent.trim() ?? null } })()`)
expect('IV-11: a token clicked goes where the caret is in the format, and the setting follows', formatAfter, s => s.value === 'YYYY' + formatBefore && s.setting === s.value && s.caret === 4)
expect('IV-12: and the result under it begins with the year of the sample', formatAfter.preview, p => p.startsWith('2026'))
await click(formatInput, 200)
await key('End', 'End', 35)
await click(chip(formatLine, '%d'), 500)
expect('IV-13: an Xshell date token too', await page.evaluate(`(${formatInput}).value`), 'YYYY' + formatBefore + '%d')
expect('IV-14: its tip says the day of the sample', [await tipOn(chip(formatLine, '%d')), await tipOf('29')], ([tip, said]) => tip === said)

// ------------------------------------------------------------ the millisecond, in a variable and as Xshell writes it
await click(nameInput, 200)
await key('a', 'KeyA', 65, 2)
await click(chip(nameLine, '{millisecond}'), 500)
v = await state()
expect('IV-15: {millisecond} is put in place of what is selected, and gives the milliseconds of the sample session, three digits', [v.value, v.preview], ([value, preview]) => value === '{millisecond}' && /[\\/]123\.log$/.test(preview))
await key('End', 'End', 35)
await click(chip(nameLine, '%L'), 500)
v = await state()
expect('IV-16: Xshell\'s %L is put after it, and gives the same', [v.value, v.preview], ([value, preview]) => value === '{millisecond}%L' && /[\\/]123123\.log$/.test(preview))
expect('IV-17: and the tip on each says the milliseconds of the sample session', [[await tipOn(chip(nameLine, '{millisecond}')), await tipOn(chip(nameLine, '%L'))], await Promise.all([tipOf('123'), tipOf('123')])], ([tips, said]) => JSON.stringify(tips) === JSON.stringify(said))
await page.shot(`${shotDir}/insert-variables.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
