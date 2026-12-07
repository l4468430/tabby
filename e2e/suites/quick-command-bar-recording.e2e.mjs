// Real-mouse & real-keystroke E2E test for the Quick Command Bar (docked footer) record/stop buttons.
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

async function mouseClick (selectorExpr) {
  const rect = await page.evaluate(`(() => {
    const el = ${selectorExpr};
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`)
  if (!rect || rect.w === 0 || rect.h === 0) {
    throw new Error(`mouseClick target not visible: ${selectorExpr} -> ${JSON.stringify(rect)}`)
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await sleep(180)
  return rect
}

async function typeText (text) {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}

async function pressEnter () {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(120)
}

const barState = `(() => {
  const bar = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => !e.classList.contains('d-none'));
  if (!bar) return null;
  const btns = [...bar.querySelectorAll('button')].map(b => ({ html: b.innerHTML.replace(/\\s+/g, ' ').trim(), text: b.textContent.trim(), disabled: b.disabled, cls: b.className }));
  return { btns };
})()`

await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready); })()`, 60, 300)
await sleep(800)

// Turn the quick command bar ON through the real context-menu equivalent: the service API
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
await page.evaluate(`(() => {
  const injector = ng.getComponent(document.querySelector('app-root')).injector;
  const tools = injector.get(window.ng ? (Object.keys(window).length && 'x') : 'x');
  return true;
})()`).catch(() => null)
// Enable the bar via the component's own service (the context-menu checkbox calls exactly this)
await page.evaluate(`(() => {
  const bar = document.querySelector('session-tools-quick-command-bar');
  const tools = ng.getComponent(bar).tools;
  const tab = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab;
  tools.setQuickCommandBarEnabled(true);
  return true;
})()`)
await page.until(`(() => ${barState})()?.btns?.length > 0`, 30, 200)
await sleep(400)

// BAR-1: idle state has a record circle (not disabled) and no stop button
const idle = await page.evaluate(`(() => ${barState})()`)
expect('BAR-1: Idle bar shows enabled record circle and no stop button', idle, s =>
  s.btns.some(b => b.html.includes('fa-circle') && !b.disabled) && !s.btns.some(b => b.html.includes('fa-stop'))
)

// BAR-2: click the record circle with the real mouse
await mouseClick(`[...document.querySelectorAll('session-tools-quick-command-bar button')].find(b => b.innerHTML.includes('fa-circle'))`)
await sleep(300)
const afterStart = await page.evaluate(`(() => ${barState})()`)
expect('BAR-2: After clicking record, bar shows red stop button with count 0', afterStart, s =>
  s.btns.some(b => b.html.includes('fa-stop') && b.cls.includes('btn-danger') && b.text.trim() === '0')
)

// BAR-3: type 2 commands, the bar count must update live without any UI interaction
await mouseClick(`document.querySelector('.xterm-screen')`)
await typeText('echo BAR_STEP_ONE')
await pressEnter()
await sleep(500)
const afterOne = await page.evaluate(`(() => ${barState})()`)
expect('BAR-3: Bar count updates live to 1 after first command', afterOne, s => s.btns.some(b => b.html.includes('fa-stop') && b.text.trim() === '1'))
await typeText('echo BAR_STEP_TWO')
await pressEnter()
await sleep(500)
const afterTwo = await page.evaluate(`(() => ${barState})()`)
expect('BAR-4: Bar count updates live to 2 after second command', afterTwo, s => s.btns.some(b => b.html.includes('fa-stop') && b.text.trim() === '2'))
await page.shot(`${shotDir}/04-bar-recording.png`)

// BAR-5: click the red stop button -> save modal pre-filled
await mouseClick(`[...document.querySelectorAll('session-tools-quick-command-bar button')].find(b => b.innerHTML.includes('fa-stop'))`)
await page.until(`!!document.querySelector('ngb-modal-window textarea')`, 25, 150)
await sleep(300)
const modalState = await page.evaluate(`(() => {
  const modal = document.querySelector('ngb-modal-window');
  return {
    command: modal.querySelector('textarea')?.value || '',
    lineByLine: !!modal.querySelector('#quick-line-by-line')?.checked,
  };
})()`)
expect('BAR-5: Stop button opens save modal pre-filled with both commands', modalState, s =>
  s.command === 'echo BAR_STEP_ONE\necho BAR_STEP_TWO' && s.lineByLine === true
)
await page.shot(`${shotDir}/05-bar-save-modal.png`)

// ---- the pauses between the commands, as they were typed
const TOOLS = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tools`
const TAB = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tab`
/** Of the dialog: whether it offers to keep the pauses as recorded, whether it does, what it says of them, and whether the delay between lines can be set */
const pauseState = () => page.evaluate(`(() => {
  const m = document.querySelector('ngb-modal-window'); const box = m.querySelector('#quick-keep-pauses');
  const said = [...m.querySelectorAll('small.text-muted')].map(s => s.textContent.replace(/\\s+/g, ' ').trim()).find(t => /\\d/.test(t) && !/\\$\\{|Ctrl\\+Enter/.test(t)) ?? null;
  return { offered: !!box, kept: box?.checked ?? null, disabled: box?.disabled ?? null, said, warned: m.querySelectorAll('small.text-warning').length, delayDisabled: m.querySelector('input[type="number"]')?.disabled ?? null };
})()`)
let ps = await pauseState()
expect('BAR-5a: the dialog offers to keep the pauses as recorded, on by default; while it does, the delay between lines gives way', ps, s => s.offered && s.kept === true && s.disabled === false && s.delayDisabled === true && s.warned === 0)
// about a second was typed between the two commands: half of waiting and the typing of the second
const pauseSaid = Number((/^([\d.]+)/.exec(ps.said?.split(',')[0] ?? '') ?? [])[1])
expect('BAR-5b: it says the pause as it was typed, about a second', pauseSaid, n => n >= 0.6 && n <= 3)
await page.shot(`${shotDir}/05b-bar-save-modal-pauses.png`)
await mouseClick(`document.querySelector('ngb-modal-window label[for="quick-keep-pauses"]')`)
expect('BAR-5c: ticked off with a real click, the delay between lines is set again', await pauseState(), s => s.kept === false && s.delayDisabled === false)
await mouseClick(`document.querySelector('ngb-modal-window label[for="quick-keep-pauses"]')`)
expect('BAR-5d: and ticked again, the pauses are kept', (await pauseState()).kept, true)

// Cancel the modal, bar must be back to idle
await mouseClick(`document.querySelector('ngb-modal-window .btn-secondary')`)
await page.until(`!document.querySelector('ngb-modal-window')`, 25, 150)
await sleep(400)
const backIdle = await page.evaluate(`(() => ${barState})()`)
expect('BAR-6: After cancelling, bar returns to idle record circle', backIdle, s =>
  s.btns.some(b => b.html.includes('fa-circle')) && !s.btns.some(b => b.html.includes('fa-stop'))
)

// ---- recorded again and saved, then run from the bar: the second line waits as long as was typed before it
const recordButton = `[...document.querySelectorAll('session-tools-quick-command-bar button')].find(b => b.innerHTML.includes('fa-circle'))`
const stopButton = `[...document.querySelectorAll('session-tools-quick-command-bar button')].find(b => b.innerHTML.includes('fa-stop'))`
/** Types two commands with a pause between them while recording, stops, and leaves the dialog of the save open */
const recordTwo = async (first, second, pauseMs) => {
  await mouseClick(recordButton)
  await sleep(300)
  await mouseClick(`document.querySelector('.xterm-screen')`)
  await typeText(`echo ${first}`)
  await pressEnter()
  await sleep(pauseMs)
  await typeText(`echo ${second}`)
  await pressEnter()
  await sleep(300)
  await mouseClick(stopButton)
  await page.until(`!!document.querySelector('ngb-modal-window textarea')`, 25, 150)
  await sleep(300)
}
const saveDialog = async () => {
  await mouseClick(`document.querySelector('ngb-modal-window .btn-primary')`)
  await page.until(`!document.querySelector('ngb-modal-window')`, 25, 150)
  await sleep(400)
}
const savedOnes = prefix => page.evaluate(`(${TOOLS}).tools.quickCommands.filter(c => c.command.startsWith(${JSON.stringify('echo ' + prefix)})).map(c => ({ name: c.name, text: c.command, lines: !!c.lineByLine, delay: c.lineDelayMs ?? null, pauses: c.linePauses ?? null }))`)
// what the terminal is sent, with the time of each line
await page.evaluate(`(() => { const tab = ${TAB}; window.__sent = []; const old = tab.sendInput.bind(tab); tab.sendInput = (data, fromTerminal) => { if (typeof data === 'string' && data.endsWith('\\r')) window.__sent.push({ text: data.trim(), at: performance.now() }); return old(data, fromTerminal) }; return true })()`)

await recordTwo('BAR_SLOW_ONE', 'BAR_SLOW_TWO', 1500)
await saveDialog()
let saved = await savedOnes('BAR_SLOW')
expect('BAR-7: saved with a real click, the quick command keeps the pause as it was recorded, some two seconds', saved, list => list.length === 1 && list[0].lines === true && list[0].text === 'echo BAR_SLOW_ONE\necho BAR_SLOW_TWO' && Array.isArray(list[0].pauses) && list[0].pauses.length === 1 && list[0].pauses[0] >= 1200 && list[0].pauses[0] <= 4000)
await page.evaluate(`window.__sent = []`)
await mouseClick(`[...document.querySelectorAll('session-tools-quick-command-bar .quick-bar-btn')].find(b => b.textContent.trim() === ${JSON.stringify(saved[0]?.name ?? 'echo BAR_SLOW_ONE')})`)
await sleep(saved[0].pauses[0] + 1500)
let sent = await page.evaluate(`window.__sent.filter(s => s.text.startsWith('echo BAR_SLOW'))`)
expect('BAR-8: run from the bar with a real click, the second line is sent after the pause that was typed before it, as the quick command says', [sent, saved[0].pauses[0]], ([list, pause]) => list.length === 2 && list[0].text === 'echo BAR_SLOW_ONE' && list[1].text === 'echo BAR_SLOW_TWO' && Math.abs(list[1].at - list[0].at - pause) <= 150)
expect('BAR-9: and both lines ran in the terminal: typed once, and once more by the quick command', await page.evaluate(`(() => { const b = ${TAB}.frontend.xterm.buffer.active; let n = 0; for (let r = 0; r < b.length; r++) { if (/^\\s*BAR_SLOW_TWO\\s*$/.test(b.getLine(r)?.translateToString(true) || '')) n++ } return n })()`), n => n >= 2)

// ---- the pauses ticked off before saving: the lines wait the delay set for all of them
await recordTwo('BAR_FAST_ONE', 'BAR_FAST_TWO', 1200)
await mouseClick(`document.querySelector('ngb-modal-window label[for="quick-keep-pauses"]')`)
expect('BAR-10: with the pauses ticked off for real, the delay between lines is the one to wait', await pauseState(), s => s.kept === false && s.delayDisabled === false)
await saveDialog()
saved = await savedOnes('BAR_FAST')
expect('BAR-10a: and the quick command is saved without pauses', saved, list => list.length === 1 && list[0].lines === true && list[0].pauses === null && list[0].delay === 200)
await page.evaluate(`window.__sent = []`)
await mouseClick(`[...document.querySelectorAll('session-tools-quick-command-bar .quick-bar-btn')].find(b => b.textContent.trim() === ${JSON.stringify(saved[0]?.name ?? 'echo BAR_FAST_ONE')})`)
await sleep(1500)
sent = await page.evaluate(`window.__sent.filter(s => s.text.startsWith('echo BAR_FAST'))`)
expect('BAR-11: run from the bar, its lines are sent one delay after the other, not the pause that was typed', sent, list => list.length === 2 && (list[1].at - list[0].at) >= 150 && (list[1].at - list[0].at) <= 450)
expect('BAR-12: and the bar is back to idle, ready to record again', await page.evaluate(`(() => ${barState})()`), s =>
  s.btns.some(b => b.html.includes('fa-circle')) && !s.btns.some(b => b.html.includes('fa-stop'))
)
await page.shot(`${shotDir}/06-bar-after-replay.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
