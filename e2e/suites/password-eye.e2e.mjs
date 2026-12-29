// The eye that shows a password as it was typed, with real mouse and keyboard, in the three places
// one is typed:
//
//   - the dialog that asks for a password (PromptModalComponent, asked here from the editor of an
//     SSH profile by its button to set a password);
//   - the field of the word of a serial port on another machine, in the editor of such a profile;
//   - the panel of the keyboard-interactive authentication of SSH.
//
// No SSH server is on this machine to ask a question. The suite listens on 127.0.0.1 itself and
// says nothing to whoever connects, as an SSH client then waits for the server's first words until
// it gives up. While the tab is so connecting, the suite puts a question on the tab as the handler
// of its session's questions does, and the tab shows the panel. The question is the suite's own:
// the panel, what is typed into it and what it answers are the app's.
//
// The passwords of SSH profiles are kept by their keeper in the keychain of the machine, under the
// name of the connection, which is no folder of the instance: the suite stands in for the keeper,
// and nothing of a test is kept there.
import { connect, sleep } from '../cdp-lib.mjs'
import { createServer } from 'node:net'

const [port, shotDir] = process.argv.slice(2)
const PROFILE = 'EYE-SSH'
const SILENT_PORT = Number(process.env.TABBY_TEST_SSH_SILENT_PORT || 18596)
const page = await connect(port)

// says nothing to a client: the server of this suite, on 127.0.0.1 only
let sockets = []
const silent = createServer(socket => {
    sockets.push(socket)
    socket.on('error', () => { /* a client gone is no matter */ })
    socket.on('close', () => { sockets = sockets.filter(s => s !== socket) })
})
try {
    await new Promise((resolve, reject) => {
        silent.once('error', reject)
        silent.listen(SILENT_PORT, '127.0.0.1', resolve)
    })
} catch (error) {
    if (error.code !== 'EADDRINUSE') {
        throw error
    }
    console.log(`SKIP  port ${SILENT_PORT} is in use already: the server of the suite cannot listen there`)
    silent.close()
    page.close()
    process.exit(0)
}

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
await sleep(1000)

const evaluate = expr => page.evaluate(expr)
/** What the interface says for a text, in its language: read off the translate service of the session tools */
const said = id => evaluate(`ng.getComponent(document.querySelector('session-tools-compose-bar')).tools.translate.instant(${JSON.stringify(id)})`)
const scrolledTo = expr => evaluate(`(() => { const el = ${expr}; if (!el) return false; const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) { el.scrollIntoView({ block: 'center' }) } return true })()`)
const center = async expr => evaluate(`(() => { const el = ${expr}; if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height } })()`)
const press = async (r, clickCount = 1) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount })
}
const mouse = async (r, clickCount = 1) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await press(r, clickCount)
}
const click = async (expr, wait = 400) => {
  await scrolledTo(expr)
  await sleep(150)
  const r = await center(expr)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr.slice(0, 160)} -> ${JSON.stringify(r)}`)
  await mouse(r)
  await sleep(wait)
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(30)
  }
}
const key = async (k, code, vk, text, wait = 300) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(wait)
}
/** What a field shows and holds, and whether it has the focus, the caret where */
const field = async expr => evaluate(`(() => { const i = ${expr}; if (!i) return null; return { type: i.type, value: i.value, focused: document.activeElement === i, caret: i.selectionStart } })()`)
/** Which eye the button by a field shows: the open one when what is typed is hidden, crossed out when it is shown */
const eyeOf = async expr => evaluate(`(() => { const i = (${expr}).querySelector('i'); return i ? { open: i.classList.contains('fa-eye'), crossed: i.classList.contains('fa-eye-slash') } : null })()`)
/** Whether the eye stands beside the field, on a line with it, and how much of the line the field has */
const beside = async (inputExpr, eyeExpr) => evaluate(`(() => { const i = ${inputExpr}; const b = ${eyeExpr}; if (!i || !b) return null; const a = i.getBoundingClientRect(); const c = b.getBoundingClientRect(); return { beside: Math.abs((a.top + a.height / 2) - (c.top + c.height / 2)) < 6 && c.left >= a.right - 2, fieldWidth: Math.round(a.width) } })()`)
/** The tip on a button, once the pointer is on it; the pointer taken off after */
const tipOn = async expr => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 })
  await page.until(`!document.querySelector('.tooltip.show')`, 20, 150)
  const r = await center(expr)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.until(`!!document.querySelector('.tooltip.show .tooltip-inner')`, 20, 150)
  const text = await evaluate(`document.querySelector('.tooltip.show .tooltip-inner')?.textContent.trim() ?? null`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 })
  await page.until(`!document.querySelector('.tooltip.show')`, 20, 150)
  return text
}

const settingsHeader = `[...document.querySelectorAll('tab-header')].find(h => /设置|Settings/.test(h.textContent || ''))`
/** The row of the SSH profile on the page of the profiles */
const ROW = `[...document.querySelectorAll('settings-tab .tab-content > .tab-pane.active .collapse-item')].find(r => r.querySelector('span.no-wrap')?.textContent.trim() === ${JSON.stringify(PROFILE)})`
/** The element Angular made for the editor of the SSH profile, which has no name of its own */
const SSH_EDITOR = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'hasSavedPassword' in c } catch { return false } })`
/** The tab of SSH opened: its element, and the component Angular made for it */
const SSH_EL = `document.querySelectorAll('ssh-tab')[document.querySelectorAll('ssh-tab').length - 1]`
const SSH_TAB = `(${SSH_EL} ? ng.getComponent(${SSH_EL}) : null)`
/** The panel as shown in the tab of SSH */
const PANEL = `(${SSH_EL})?.querySelector('keyboard-interactive-auth-panel')`
/** The element Angular made for the editor of the serial profile, which has no name of its own */
const SERIAL_EDITOR = `[...document.querySelectorAll('ng-component')].find(e => { try { const c = ng.getComponent(e); return !!c && 'foundPorts' in c } catch { return false } })`
/** The line of the word asked by a server, the one with the eye: the word of the sharing has none, being shown as typed */
const WORD_LINE = `[...(${SERIAL_EDITOR})?.querySelectorAll('.form-line') ?? []].find(l => /^(口令|Word)$/.test(l.querySelector('.title')?.textContent.trim() ?? '') && l.querySelector('.input-group button'))`
/** The dialog that asks, the last one opened */
const PROMPT = `[...document.querySelectorAll('ngb-modal-window')].at(-1)`

/** Opens the editor of the SSH profile with a click on its row, held back for a moment */
const openSshEditor = async () => {
  const r = await center(ROW)
  await press(r)
  if (!await page.until(`document.querySelectorAll('ngb-modal-window').length === 1 && !!(${SSH_EDITOR})`, 40, 150)) throw new Error('the editor of the SSH profile did not open')
  await sleep(500)
}
const closeEditor = async () => {
  await key('Escape', 'Escape', 27)
  await page.until(`!document.querySelector('ngb-modal-window')`, 20, 150)
}

try {
  // ------------------------------------------------------------ the page of the profiles
  await click(`[...document.querySelectorAll('app-root button.btn-tab-bar')].find(b => /设置|Settings/.test(b.getAttribute('ng-reflect-ngb-tooltip') || ''))`, 1200)
  await page.until(`!!document.querySelector('settings-tab')`, 30, 150)
  await click(`[...document.querySelectorAll('settings-tab ul.nav-pills a.nav-link')].find(a => /配置和连接|Profiles/.test(a.textContent || ''))`, 900)
  await page.until(`!!(${ROW})`, 30, 150)
  const show = await said('Show the password')
  const hide = await said('Hide the password')
  const showResponse = await said('Show the response')
  const hideResponse = await said('Hide the response')

  // ------------------------------------------------------------ the keeper of passwords: stood in for
  // reached through the editor, which has it; from then on it keeps nothing, and tells what it was asked to keep
  await openSshEditor()
  await evaluate(`(() => { const keeper = ng.getComponent(${SSH_EDITOR}).passwordStorage; const standIn = { kept: null, asked: [] }; keeper.savePassword = async (profile, password, username) => { standIn.asked.push({ user: username ?? profile.options.user, host: profile.options.host, password }); standIn.kept = password }; keeper.loadPassword = async () => standIn.kept; keeper.deletePassword = async () => { standIn.kept = null }; window.__eyeKeeper = standIn; return true })()`)
  await closeEditor()

  // ------------------------------------------------------------ the panel of SSH: a question put on a tab still connecting
  // two clicks on the row open the connection
  const row = await center(ROW)
  await mouse(row, 1)
  await sleep(60)
  await press(row, 2)
  await sleep(600)
  if (!await page.until(`!!(${SSH_TAB})`, 60, 150)) throw new Error('the tab of SSH did not open')
  // the question is the suite's own, in the shape of what an SSH session asks; put on the tab as the handler of its session's questions does, in the zone of the app that it be drawn. What the panel makes of it is the app's
  await evaluate(`(() => { const t = ${SSH_TAB}; const p = {
    name: 'Password authentication',
    instruction: '',
    prompts: [{ prompt: 'Password: ', echo: false }, { prompt: 'Verification code: ', echo: false }],
    responses: ['', ''],
    answered: null,
    isAPasswordPrompt (i) { return this.prompts[i].prompt.toLowerCase().includes('password') && !this.prompts[i].echo },
    respond () { this.answered = this.responses.slice() },
    reject () { this.rejected = true },
  }; window.__eyeQuestion = p; t.zone.run(() => { t.activeKIPrompt = p }); return true })()`)
  await page.until(`!!(${PANEL}?.querySelector('input'))`, 40, 150)
  const P_INPUT = `(${PANEL})?.querySelector('.input-group input.form-control')`
  const P_EYE = `(${PANEL})?.querySelector('.input-group button')`
  const P_NEXT = `[...(${PANEL})?.querySelectorAll('.d-flex.mt-3 button.btn-primary') ?? []].at(-1)`
  const question = () => evaluate(`(${PANEL})?.querySelector('.prompt-text')?.textContent.trim() ?? null`)
  let f = await field(P_INPUT)
  expect('EYE-1: the panel of SSH asks its first question with a field that hides what is typed, and an eye beside it', [await question(), f, await eyeOf(P_EYE)], ([q, v, eye]) => q === 'Password:' && v?.type === 'password' && v.value === '' && eye?.open === true && eye.crossed === false)
  expect('EYE-1b: there the eye stands beside the field, on a line with it', await beside(P_INPUT, P_EYE), v => v?.beside === true)
  await click(P_INPUT, 200)
  await typeText('ki-secret')
  f = await field(P_INPUT)
  expect('EYE-2: typed for real, the field holds it and still hides it', f, v => v?.type === 'password' && v.value === 'ki-secret' && v.focused === true)
  await click(P_EYE, 400)
  f = await field(P_INPUT)
  expect('EYE-3: a click on the eye shows what was typed, and leaves the field the one with the focus, the caret at the end', [f, await eyeOf(P_EYE)], ([v, eye]) => v?.type === 'text' && v.value === 'ki-secret' && v.focused === true && v.caret === v.value.length && eye.crossed === true && eye.open === false)
  await typeText('+')
  f = await field(P_INPUT)
  expect('EYE-4: typing goes on where the caret was, at the end of what was typed', f, v => v?.value === 'ki-secret+' && v.caret === v.value.length)
  await page.shot(`${shotDir}/password-eye-1-ssh-panel-shown.png`)
  expect('EYE-5: the tip on the eye says now that it hides what was typed', [await tipOn(P_EYE), hideResponse], ([tip, text]) => tip === text)
  await click(P_EYE, 400)
  f = await field(P_INPUT)
  expect('EYE-6: a click again hides it, the caret still at the end, and the eye is the open one again', [f, await eyeOf(P_EYE), await tipOn(P_EYE), showResponse], ([v, eye, tip, text]) => v?.type === 'password' && v.value === 'ki-secret+' && v.caret === v.value.length && eye.open === true && tip === text)
  await click(P_NEXT, 600)
  f = await field(P_INPUT)
  expect('EYE-7: the next question comes in a field that hides what is typed from the start, empty', [await question(), f, await eyeOf(P_EYE)], ([q, v, eye]) => q === 'Verification code:' && v?.type === 'password' && v.value === '' && eye.open === true)
  await click(P_INPUT, 200)
  await typeText('654321')
  await click(P_EYE, 400)
  f = await field(P_INPUT)
  expect('EYE-8: typed for real and shown by the eye, the code is as typed', f, v => v?.type === 'text' && v.value === '654321' && v.focused === true)
  await click(P_NEXT, 600)
  expect('EYE-9: finished, the panel is gone, and the session was answered what was typed, a question at a time', [await evaluate(`!!(${PANEL})`), await evaluate(`window.__eyeQuestion.answered`)], ([shown, answered]) => shown === false && JSON.stringify(answered) === JSON.stringify(['ki-secret+', '654321']))

  // ------------------------------------------------------------ the word of a serial port on another machine
  await click(settingsHeader, 800)
  await page.until(`!!(${ROW})`, 30, 150)
  await click(`[...document.querySelectorAll('settings-tab button.btn-primary')].find(b => /新建|New/.test(b.textContent || ''))`, 500)
  await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(b => /^(新配置|New profile)$/.test((b.textContent || '').trim()))`, 900)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^(网络串口|Network serial)$/.test((e.querySelector('.title')?.textContent ?? '').trim()))`, 1200)
  if (!await evaluate(`!!(${SERIAL_EDITOR})`)) throw new Error('the editor of the serial profile did not open')
  const W_INPUT = `(${WORD_LINE})?.querySelector('.input-group input.form-control')`
  const W_EYE = `(${WORD_LINE})?.querySelector('.input-group button')`
  const wordKept = () => evaluate(`ng.getComponent(${SERIAL_EDITOR}).profile.options.password`)
  f = await field(W_INPUT)
  expect('EYE-10: in the editor of a serial profile for a port on another machine, the word is typed in a field that hides it, with an eye beside it', [f, await wordKept()], ([v, kept]) => v?.type === 'password' && v.value === '' && !kept)
  // in a column so narrow the eye went under the field once: the app gives a group of a field and a button a third of its line
  expect('EYE-10b: the eye stands beside the word field, on a line with it, and the field keeps most of the column', await beside(W_INPUT, W_EYE), v => v?.beside === true && v.fieldWidth >= 90)
  await click(W_INPUT, 200)
  await typeText('word-1')
  await click(W_EYE, 400)
  f = await field(W_INPUT)
  expect('EYE-11: typed for real and shown by the eye, the field holds the word with the caret at the end, and the profile has it', [f, await wordKept(), await eyeOf(W_EYE), await tipOn(W_EYE), hide], ([v, kept, eye, tip, text]) => v?.type === 'text' && v.value === 'word-1' && v.focused === true && v.caret === v.value.length && kept === 'word-1' && eye.crossed === true && tip === text)
  await page.shot(`${shotDir}/password-eye-2-serial-word-shown.png`)
  await click(W_EYE, 400)
  expect('EYE-12: a click again hides the word, and the tip says so', [await field(W_INPUT), await tipOn(W_EYE), show], ([v, tip, text]) => v?.type === 'password' && v.value === 'word-1' && tip === text)
  await closeEditor()

  // ------------------------------------------------------------ the dialog that asks for a password
  await click(settingsHeader, 800)
  await page.until(`!!(${ROW})`, 30, 150)
  await openSshEditor()
  expect('EYE-13: the editor of the SSH profile has its button to set a password, none being saved', [await evaluate(`!!((${SSH_EDITOR})?.querySelector('button.btn-success'))`), await evaluate(`ng.getComponent(${SSH_EDITOR}).hasSavedPassword`)], ([button, saved]) => button === true && saved === false)
  await click(`(${SSH_EDITOR})?.querySelector('button.btn-success')`, 900)
  await page.until(`document.querySelectorAll('ngb-modal-window').length === 2 && !!((${PROMPT})?.querySelector('.modal-body input'))`, 30, 150)
  await sleep(400)
  const D_INPUT = `(${PROMPT})?.querySelector('.modal-body .input-group input.form-control')`
  const D_EYE = `(${PROMPT})?.querySelector('.modal-body .input-group button')`
  f = await field(D_INPUT)
  expect('EYE-14: the dialog that asks for a password has a field that hides what is typed, the focus in it, and an eye beside it', [await evaluate(`(${D_INPUT})?.placeholder ?? null`), f, await eyeOf(D_EYE)], ([placeholder, v, eye]) => /tester@127\.0\.0\.1/.test(placeholder ?? '') && v?.type === 'password' && v.value === '' && v.focused === true && eye.open === true)
  expect('EYE-14b: there the eye stands beside the field, on a line with it', await beside(D_INPUT, D_EYE), v => v?.beside === true)
  await typeText('eye-secret-1')
  await click(D_EYE, 400)
  f = await field(D_INPUT)
  expect('EYE-15: typed for real, then the eye clicked: the password is shown as typed, the field keeping the focus and the caret at the end', [f, await eyeOf(D_EYE)], ([v, eye]) => v?.type === 'text' && v.value === 'eye-secret-1' && v.focused === true && v.caret === v.value.length && eye.crossed === true)
  await typeText('x')
  await page.shot(`${shotDir}/password-eye-3-dialog-shown.png`)
  expect('EYE-16: typing goes on at the end', await field(D_INPUT), v => v?.value === 'eye-secret-1x' && v.caret === v.value.length && v.type === 'text')
  expect('EYE-17: the tip on the eye says it hides the password', [await tipOn(D_EYE), hide], ([tip, text]) => tip === text)
  await click(D_EYE, 400)
  f = await field(D_INPUT)
  expect('EYE-18: a click again hides it, the caret still at the end, and the tip says so', [f, await tipOn(D_EYE), show], ([v, tip, text]) => v?.type === 'password' && v.value === 'eye-secret-1x' && v.caret === v.value.length && tip === text)
  await page.shot(`${shotDir}/password-eye-4-dialog-hidden.png`)
  await key('Enter', 'Enter', 13, '\r')
  await page.until(`document.querySelectorAll('ngb-modal-window').length === 1`, 30, 150)
  expect('EYE-19: Enter in the dialog gives the password typed, as typed with the eye shown and hidden: the dialog is gone, the keeper was asked to keep it for the connection, and the editor of the profile says one is saved', [await evaluate(`ng.getComponent(${SSH_EDITOR}).hasSavedPassword`), await evaluate(`(${SSH_EDITOR})?.textContent.replace(/\\s+/g, ' ') ?? ''`), await evaluate(`window.__eyeKeeper.asked`)], ([saved, text, asked]) => saved === true && /已保存|saved/i.test(text) && JSON.stringify(asked) === JSON.stringify([{ user: 'tester', host: '127.0.0.1', password: 'eye-secret-1x' }]))
  await page.shot(`${shotDir}/password-eye-5-editor-saved.png`)
} finally {
  for (const socket of sockets) {
    socket.destroy()
  }
  await new Promise(resolve => silent.close(resolve))
}

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
