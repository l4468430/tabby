// A rule's pattern that will not work is said so under the rule in the settings, in the language
// of the interface: an expression that does not parse, which the engines skip without a word, and
// one written with slashes and flags. It is read again as the pattern is typed for real, and as a
// rule is made a regular expression or a plain keyword again. Real mouse and keyboard.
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
// the page of the session tools, wherever the settings keeps it in the pane
const PAGE = `${PANE}.querySelector('.content-box')`
// what the interface says for a text of the source, and for one with its parameters
const word = id => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)})`)
const said = (id, params) => page.evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)}, ${JSON.stringify(params)})`)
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
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
    await sleep(60)
  }
  await sleep(500)
}
const key = async (k, code, vk, modifiers = 0) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(350)
}
// the rows of the highlight rules, with what is said under them
const ROWS = `[...${PANE}.querySelectorAll('.rule-row')]`
const CARDS = `[...${PANE}.querySelectorAll('.p-2.rounded.border')]`
const view = () => page.evaluate(`(() => {
  const pane = ${PANE}
  const c = ng.getComponent(${PAGE})
  const hintOf = el => { const h = el; if (!h) return null; return { text: h.textContent.trim(), danger: h.classList.contains('text-danger'), warning: h.classList.contains('text-warning') } }
  return {
    pageShown: ng.getComponent(${S}).shownPageId,
    read: c.ruleProblems.map(p => p && p.kind),
    triggerRead: c.triggerProblems.map(p => p && p.kind),
    rows: ${ROWS}.map(row => {
      const input = row.querySelector('input.form-control[type="text"]')
      return { pattern: input.value, placeholder: input.getAttribute('placeholder'), invalid: input.classList.contains('is-invalid'), hint: hintOf(row.parentElement.querySelector('.small')) }
    }),
    cards: ${CARDS}.map(card => {
      const input = card.querySelectorAll('input.form-control[type="text"]')[1]
      return { pattern: input.value, invalid: input.classList.contains('is-invalid'), hint: hintOf(card.querySelector('.small')) }
    }),
    // what is kept of the rules: nothing of what was read for the page
    keys: [...new Set(c.cfg.highlight.rules.flatMap(rule => Object.keys(rule)).concat(c.cfg.triggers.rules.flatMap(rule => Object.keys(rule))))].sort(),
  }
})()`)

// ------------------------------------------------------------ the page of the session tools
const gear = `[...document.querySelectorAll('button.btn-tab-bar')].find(b => /设置|設置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`
// the tab bar is drawn a moment after the session is up
await page.until(`!!(${gear})`, 40, 250)
await click(gear, 1200)
await page.until(`!!document.querySelector('settings-tab')`, 30, 150)
await sleep(500)
const toolsWord = await word('Session tools')
const toolsLink = `[...document.querySelectorAll('settings-tab ul.nav-pills a.nav-link')].find(a => a.textContent.trim() === ${JSON.stringify(toolsWord)})`
await page.until(`!!(${toolsLink})`, 30, 200)
await click(toolsLink, 900)
await page.until(`!!(${PANE}?.querySelector('.rule-row'))`, 30, 200)
await sleep(500)

const invalidSaid = await said('Not a valid regular expression, and skipped until it is fixed: {reason}', { reason: '' })
const slashesSaid = await word('Written as /expression/flags? The slashes and what follows them are matched as typed: give only the expression itself.')
const placeholderSaid = await word('Keyword or regular expression')

let v = await view()
expect('PH-1: the page of the session tools is shown, with its rules', v, s => s.pageShown !== 'profiles' && s.rows.length === 4 && s.cards.length === 2)
expect('PH-2: the pattern of every rule is read as the page opens: an expression that does not parse, one written with slashes, the others sound', [v.read, v.triggerRead], ([r, t]) => JSON.stringify(r) === JSON.stringify(['error', 'warning', null, null]) && JSON.stringify(t) === JSON.stringify(['error', null]))
expect('PH-3: under the rule whose expression does not parse it is said so, as an error, with the engine\'s reason', v.rows[0], r => r.invalid === true && r.hint?.danger === true && r.hint.text.includes(invalidSaid.replace('{}', '')) && /Unterminated group/.test(r.hint.text))
expect('PH-4: the input of that pattern is marked', v.rows[0].invalid, true)
expect('PH-5: a rule written with slashes and flags has a warning under it, and its input is not marked', v.rows[1], r => r.invalid === false && r.hint?.warning === true && r.hint.text === slashesSaid)
expect('PH-6: a sound expression and a plain keyword have nothing under them, typed "(" or not', [v.rows[2].hint, v.rows[3]], ([hint, plain]) => hint === null && plain.hint === null && plain.pattern === '(')
expect('PH-7: the placeholder of a pattern is in the language of the interface', v.rows[0].placeholder, p => p === placeholderSaid && (process.env.TABBY_TEST_LANG === 'en-US' || /\p{Script=Han}/u.test(p)))
expect('PH-8: the trigger whose expression does not parse has it said under its card, the other nothing', v.cards, c => c[0].invalid === true && c[0].hint?.danger === true && /Unterminated character class|Range out of order|character class/.test(c[0].hint.text) && c[1].hint === null)
expect('PH-9: nothing of what was read for the page is kept with the rules', v.keys, keys => keys.every(k => ['enabled', 'pattern', 'isRegex', 'caseSensitive', 'wholeWord', 'foreground', 'background', 'bold', 'name', 'action', 'response', 'addNewLine', 'cooldownMs', 'once'].includes(k)))
await page.shot(`${shotDir}/pattern-hints-1-rules.png`)

// ------------------------------------------------------------ typed for real into a sound expression, and mended for real
const soundInput = `${ROWS}[2].querySelector('input.form-control[type="text"]')`
await click(soundInput, 200)
await key('a', 'KeyA', 65, 2)
await typeText('([a-')
v = await view()
expect('PH-10: typed into for real, an expression that no longer parses is said so at once', v.rows[2], r => r.pattern === '([a-' && r.invalid === true && r.hint?.danger === true)
await typeText('z])')
v = await view()
expect('PH-11: and mended for real, it is no longer said', v.rows[2], r => r.pattern === '([a-z])' && r.invalid === false && r.hint === null)
expect('PH-12: what is typed is kept in the config', await page.evaluate(`ng.getComponent(${PAGE}).cfg.highlight.rules[2].pattern`), '([a-z])')

// ------------------------------------------------------------ a plain keyword made a regular expression from the menu of its options
const menuOf = async (row, item) => {
  await click(`${row}.querySelector('button[ngbdropdowntoggle]')`, 500)
  await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(a => a.textContent.trim() === ${JSON.stringify(item)})`, 500)
}
const plainRow = `${ROWS}[3]`
await menuOf(plainRow, await word('Regex'))
v = await view()
expect('PH-13: a plain keyword "(" made a regular expression has it said that it does not parse', v.rows[3], r => r.invalid === true && r.hint?.danger === true)
await menuOf(plainRow, await word('Exact match'))
v = await view()
expect('PH-14: and made a plain keyword again, nothing is said', v.rows[3], r => r.invalid === false && r.hint === null)
await page.shot(`${shotDir}/pattern-hints-2-after.png`)

// ------------------------------------------------------------ the placeholder of the port and the rate in a serial profile
const profilesWord = await word('Profiles')
await click(`(() => { const links = [...document.querySelectorAll('settings-tab ul.nav-pills a.nav-link')]; return links.find(a => a.textContent.trim() === ${JSON.stringify(profilesWord)}) || links.find(a => a.textContent.includes(${JSON.stringify(profilesWord)})) })()`, 900)
await click(`[...document.querySelectorAll('settings-tab .tab-content > .tab-pane.active .collapse-item')].find(r => r.querySelector('span.no-wrap')?.textContent.trim() === 'E2E-Serial')`, 400)
await page.until(`!!document.querySelector('ngb-modal-window')`, 30, 150)
await sleep(600)
const askSaid = await word('Ask every time')
// the port and the rate: the input that holds the port, and the one that takes a number, among what is shown: the editor keeps its other tabs in the page, hidden
const placeholders = await page.evaluate(`[...document.querySelectorAll('ngb-modal-window input.form-control')].filter(i => i.getClientRects().length && (i.value === 'COM1' || i.type === 'number')).map(i => ({ value: i.value, placeholder: i.getAttribute('placeholder') }))`)
expect('PH-15: in the editor of a serial profile, the port and the rate say in the language of the interface that they are asked for', placeholders, list => list.length === 2 && list.every(p => p.placeholder === askSaid) && list[0].value === 'COM1' && list[1].value === '115200' && (process.env.TABBY_TEST_LANG === 'en-US' || /\p{Script=Han}/u.test(askSaid)))
await page.shot(`${shotDir}/pattern-hints-3-serial-profile.png`)
await key('Escape', 'Escape', 27)
await page.until(`!document.querySelector('ngb-modal-window')`, 20, 100)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
