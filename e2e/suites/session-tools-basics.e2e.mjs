// The first of the session tools: the entry of the status bar that goes red, the placeholder dialog
// of the compose bar, the quick command bar, and an output trigger that answers by itself.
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

const bufferText = async () => page.evaluate(`(() => {
  const b = (${firstPane}).frontend.xterm.buffer.active;
  const out = [];
  for (let r = 0; r <= b.baseY + b.cursorY; r++) {
    const line = b.getLine(r);
    if (line) out.push(line.translateToString(true));
  }
  return out.join('\\n');
})()`)

// Clean slate: close extra tabs
await page.evaluate(`(async () => {
  const app = (${appSvc});
  for (const t of [...app.tabs.slice(1)]) await app.closeTab(t);
  app.selectTab(app.tabs[0]);
  (${tools}).clearRememberedInputs();
  return true;
})()`)
await sleep(400)

// =========================================================================
// M1a: Placeholder modal shows explicit label & honors unchecked "Remember"
// =========================================================================
await page.evaluate(`(() => {
  const t = (${tools});
  t.config.store.sessionTools.quickCommands = [
    { name: 'Ask Once', command: 'echo PH_VAL=\${target:defaultVal}', addNewLine: true, group: 'Ops' },
    { name: 'Ping Quick', command: 'echo QUICK_BAR_CLICKED', addNewLine: true, group: 'Dev' },
  ];
  t.config.save();
  return true;
})()`)
await sleep(300)

await page.evaluate(`(() => {
  const t = (${tools});
  void t.sendQuickCommand(t.quickCommands()[0], ${firstPane});
  return true;
})()`)
await page.until(`!!document.querySelector('ngb-modal-window #quick-placeholder-remember') && !!document.querySelector('ngb-modal-window label.form-label')?.textContent?.trim()`, 30)
await sleep(200)
const phUi = await page.evaluate(`(() => {
  const m = document.querySelector('ngb-modal-window');
  return JSON.stringify({
    label: m.querySelector('label.form-label')?.textContent?.trim(),
    value: m.querySelector('input[type="text"]')?.value,
    rememberChecked: m.querySelector('#quick-placeholder-remember')?.checked,
  });
})()`)
expect('M1a: placeholder modal renders explicit label even when default value fills input', phUi, s => {
  const x = JSON.parse(s)
  return /target/.test(x.label || '') && x.value === 'defaultVal' && x.rememberChecked === true
})

// Uncheck Remember and submit
await clickElement('ngb-modal-window #quick-placeholder-remember')
await clickElement('ngb-modal-window button.btn-primary')
await sleep(900)
const remCount = await page.evaluate(`(${tools}).rememberedInputCount()`)
expect('M1b: unchecking Remember does not persist placeholder value', remCount, 0)
expect('M1c: command still executed with value', (await bufferText()).includes('PH_VAL=defaultVal'), true)

// =========================================================================
// M1d: Status bar .recording item renders red (color bug fixed in tabby-core)
// =========================================================================
await page.evaluate(`(${tools}).startRepeatSend(${firstPane}, {
  text: 'echo RED_CHECK',
  label: 'Red',
  intervalMs: 2000,
  maxRuns: 0,
  sendImmediately: false,
  waitForQuiet: true,
  quietMs: 300,
  addNewLine: true,
  lineByLine: false,
  lineDelayMs: 200
})`)
await sleep(700)
const recColor = await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('status-bar .status-bar-item')].find(e => e.textContent.includes('↻'));
  return el ? getComputedStyle(el).color : null;
})()`)
expect('M1d: status bar .recording item renders in red', recColor, c => {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(c || '')
  return !!m && Number(m[1]) > 180 && Number(m[1]) > Number(m[2]) + 80
})
await page.evaluate(`(() => { (${tools}).stopRepeatSend(${firstPane}); return true; })()`)
await sleep(600)

// =========================================================================
// M2: Quick Command Bar stacks above compose bar, filters groups, runs cmd
// =========================================================================
await page.evaluate(`(() => {
  const t = (${tools});
  t.setQuickCommandBarEnabled(true);
  return true;
})()`)
await sleep(600)
const barLayout = await page.evaluate(`(() => {
  const qb = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  const cb = [...document.querySelectorAll('session-tools-compose-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  if (!qb || !cb) return 'null';
  const qr = qb.getBoundingClientRect();
  const cr = cb.getBoundingClientRect();
  const buttons = [...qb.querySelectorAll('button.quick-bar-btn')].map(b => b.textContent.trim());
  return JSON.stringify({ aboveCompose: qr.bottom <= cr.top + 2, height: Math.round(qr.height), buttons });
})()`)
expect('M2a: quick command bar is visible and stacked above compose bar', barLayout, s => {
  const x = JSON.parse(s)
  return x && x.aboveCompose && x.height > 20 && x.buttons.includes('Ping Quick')
})
await page.shot(`${shotDir}/m123-1-quickbar.png`)

// Filter to Dev group and click Ping Quick
await page.evaluate(`(() => {
  const qb = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  const comp = ng.getComponent(qb);
  comp.selectedGroup = 'Dev';
  ng.applyChanges(comp);
  return true;
})()`)
await sleep(250)
const filteredButtons = await page.evaluate(`(() => {
  const qb = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  return [...qb.querySelectorAll('button.quick-bar-btn')].map(b => b.textContent.trim());
})()`)
expect('M2b: group filter narrows buttons to Dev group', filteredButtons, ['Ping Quick'])
await clickElement('session-tools-quick-command-bar button.quick-bar-btn')
await sleep(900)
expect('M2c: clicking quick bar button executes command', (await bufferText()).includes('QUICK_BAR_CLICKED'), true)

// =========================================================================
// M3: Output trigger matches output, auto-responds once (cooldown), no history pollution
// =========================================================================
await page.evaluate(`(() => {
  const t = (${tools});
  t.commandHistory().clear();
  t.config.store.sessionTools.triggers.enabled = true;
  t.config.store.sessionTools.triggers.rules = [{
    enabled: true,
    name: 'Auto Reply Test',
    pattern: 'TRIG_PROMPT_42',
    isRegex: false,
    caseSensitive: true,
    action: 'send',
    response: 'echo AUTO_REPLIED_OK',
    addNewLine: true,
    cooldownMs: 3000,
    once: false
  }];
  t.config.save();
  return true;
})()`)
await sleep(400)

await page.evaluate(`(() => { (${firstPane}).sendInput('cmd /c echo TRIG_PROMPT_42\\r'); return true; })()`)
await sleep(2000)
const afterTrigger = await bufferText()
const replyMatches = (afterTrigger.match(/AUTO_REPLIED_OK/g) || []).length
expect('M3a: output trigger fired automatically and ran response command', replyMatches >= 1, true)
// Expect at most 2 occurrences (echo command line + its printed output = 2, NOT a runaway loop)
expect('M3b: cooldown prevented loop firing', replyMatches <= 2, true)
const triggerPolluted = await page.evaluate(`(${tools}).commandHistory().entries().some(e => e.command.includes('AUTO_REPLIED_OK'))`)
expect('M3c: trigger auto-response did NOT pollute command history', triggerPolluted, false)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
