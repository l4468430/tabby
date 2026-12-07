// The page of the session tools in the settings, as a user goes through it in Simplified Chinese:
// every control is driven by real mouse clicks and real character-by-character keystrokes, the focus
// must never drop after a keystroke, and what each control does is read off the app. The bridge is
// given TABBY_TEST_AUDIT_PORT (18429) by typing it in, and asked over HTTP once it listens.
import { connect, prepare, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const auditPort = process.env.TABBY_TEST_AUDIT_PORT || '18429'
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

const clickXY = async (x, y) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y })
  await sleep(300)
}

const clickElement = async selector => {
  const at = JSON.parse(await page.evaluate(`(() => {
    const candidates = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => {
      if (e.disabled) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= -50 && r.left < window.innerWidth;
    });
    const el = candidates[0];
    if (!el) return 'null';
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) return 'null';
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`))
  if (!at) throw new Error(`not clickable: ${selector}`)
  await clickXY(at.x, at.y)
}

const keyEnter = async () => {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await page.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(120)
}

/**
 * Clicks an input/textarea marked by data-audit-id, optionally selects all, then types text
 * ONE CHARACTER AT A TIME with real key events, verifying activeElement stays on that exact DOM
 * node after EVERY SINGLE CHARACTER (catching focus-loss bugs caused by ngFor re-creation).
 */
const typeAndCheckFocus = async (auditId, text, { selectAll = false, charDelayMs = 80 } = {}) => {
  const sel = `[data-audit="${auditId}"]`
  await clickElement(sel)
  if (selectAll) {
    await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el?.select?.(); return true; })()`)
    await sleep(60)
  }
  let droppedAt = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n') {
      await keyEnter()
    } else {
      await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
      await sleep(charDelayMs)
    }
    const stillFocused = await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(sel)})`)
    if (!stillFocused && droppedAt === -1) {
      droppedAt = i
    }
  }
  const value = await page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.value ?? ''`)
  return { droppedAt, value }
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

// =========================================================================
// 1. Open Settings -> 会话工具 (Session tools) with real clicks
// =========================================================================
await page.evaluate(`(() => {
  const btn = [...document.querySelectorAll('button.btn-tab-bar')].find(e => /cog|gear|settings/i.test(e.innerHTML) || /Settings|设置/.test(e.title || e.getAttribute('ng-reflect-ngb-tooltip') || ''));
  if (btn) btn.setAttribute('data-audit', 'open-settings');
  return !!btn;
})()`)
await clickElement('[data-audit="open-settings"]')
await sleep(700)
await page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.nav-link, button, a')].find(e => /会话工具|Session tools/.test(e.textContent || ''));
  if (item) item.setAttribute('data-audit', 'nav-session-tools');
  return !!item;
})()`)
await clickElement('[data-audit="nav-session-tools"]')
await sleep(600)

// Check ZERO $undefined anywhere in settings text!
const hasUndefinedText = await page.evaluate(`document.body.innerText.includes('$undefined')`)
expect('1.0: no $undefined placeholder bug anywhere on Settings page', hasUndefinedText, false)

// =========================================================================
// 1.1 Quick commands: real typing focus test + gear visibility + Edit modal
// =========================================================================
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /快捷命令|Quick commands/.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  const sec = h?.parentElement;
  const addBtn = [...(sec?.querySelectorAll('button') || [])].find(b => /新建命令|New command/.test(b.textContent || ''));
  if (addBtn) addBtn.setAttribute('data-audit', 'qc-add');
  const barToggle = sec?.querySelector('toggle');
  if (barToggle) barToggle.setAttribute('data-audit', 'qc-bar-toggle');
  return !!addBtn;
})()`)
await sleep(250)

// Turn Quick command bar ON via real click on toggle
await clickElement('[data-audit="qc-bar-toggle"]')
await sleep(300)

// Click "+ 新建命令" via real mouse
await clickElement('[data-audit="qc-add"]')
await sleep(300)

// Mark Name, Command, Group inputs in the new row
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /快捷命令|Quick commands/.test(e.textContent || ''));
  const sec = h.parentElement;
  const row = sec.querySelector('.input-group');
  const inputs = row.querySelectorAll('input[type="text"]');
  const ta = row.querySelector('textarea');
  inputs[0].setAttribute('data-audit', 'qc-name');
  ta.setAttribute('data-audit', 'qc-cmd');
  inputs[1].setAttribute('data-audit', 'qc-group');
  row.querySelector('i.fa-pen')?.closest('button')?.setAttribute('data-audit', 'qc-edit');
  row.querySelector('i.fa-cog')?.closest('button')?.setAttribute('data-audit', 'qc-cog');
  return true;
})()`)

const qcNameRes = await typeAndCheckFocus('qc-name', 'ListDir')
expect('1.1a: typing into Quick Command Name keeps focus on every single char', qcNameRes, { droppedAt: -1, value: 'ListDir' })

const qcCmdRes = await typeAndCheckFocus('qc-cmd', 'echo HUMAN_LINE_1\necho HUMAN_LINE_2')
expect('1.1b: typing multi-line Quick Command keeps focus across newlines & every char', qcCmdRes, { droppedAt: -1, value: 'echo HUMAN_LINE_1\necho HUMAN_LINE_2' })

const qcGroupRes = await typeAndCheckFocus('qc-group', 'DevOps')
expect('1.1c: typing into Quick Command Group keeps focus on every single char', qcGroupRes, { droppedAt: -1, value: 'DevOps' })

// Verify gear button is cleanly visible (no black .input-group-text box, opacity === 1)
const cogStyle = JSON.parse(await page.evaluate(`(() => {
  const btn = document.querySelector('[data-audit="qc-cog"]');
  const icon = btn?.querySelector('i.fa-cog');
  return JSON.stringify({
    inBlackBox: !!btn?.closest('.input-group-text'),
    opacity: btn ? Number(getComputedStyle(btn).opacity) : 0,
    iconW: icon ? Math.round(icon.getBoundingClientRect().width) : 0,
  });
})()`))
expect('1.1d: gear button is visible with no solid black .input-group-text wrapper', cogStyle, s => !s.inBlackBox && s.opacity > 0.8 && s.iconW > 0)

// Click gear button -> click "逐行发送"
await clickElement('[data-audit="qc-cog"]')
await sleep(250)
await page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(a => /逐行发送|Send line by line/.test(a.textContent || ''));
  if (item) item.setAttribute('data-audit', 'qc-cog-lbl');
  return !!item;
})()`)
await clickElement('[data-audit="qc-cog-lbl"]')
await sleep(300)
const hasLineByLineMeta = await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /快捷命令|Quick commands/.test(e.textContent || ''));
  return /逐行|Line by line/.test(h.parentElement.innerText);
})()`)
expect('1.1e: gear dropdown toggles line-by-line and updates metadata summary', hasLineByLineMeta, true)
await page.shot(`${shotDir}/audit-1-quickcmd-cn.png`)

// Click pencil Edit button -> type new name with real keyboard -> click Save
await clickElement('[data-audit="qc-edit"]')
await page.until(`!!document.querySelector('ngb-modal-window textarea')`, 20)
await sleep(250)
// Name input is auto-focused and selected; type replacement directly!
for (const ch of 'EditedCmd') {
  await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
  await sleep(30)
}
await clickElement('ngb-modal-window button.btn-primary')
await sleep(400)
const editedName = await page.evaluate(`document.querySelector('[data-audit="qc-name"]')?.value`)
expect('1.1f: editing name in QuickCommandModal updates settings row', editedName, 'EditedCmd')

// =========================================================================
// 1.2 Output triggers: real typing focus test + gear dropdown + layout
// =========================================================================
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /输出触发器|Output triggers/.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  h?.parentElement?.querySelector('toggle')?.setAttribute('data-audit', 'trig-toggle');
  return !!h;
})()`)
await sleep(250)
await clickElement('[data-audit="trig-toggle"]')
await sleep(300)
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /输出触发器|Output triggers/.test(e.textContent || ''));
  const btn = [...(h?.parentElement?.querySelectorAll('button') || [])].find(b => /新建触发器|New trigger/.test(b.textContent || ''));
  if (btn) btn.setAttribute('data-audit', 'trig-add');
  return !!btn;
})()`)
await clickElement('[data-audit="trig-add"]')
await sleep(300)

await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /输出触发器|Output triggers/.test(e.textContent || ''));
  const card = h.parentElement.querySelector('.rounded.border');
  const inputs = card.querySelectorAll('input[type="text"]');
  inputs[0].setAttribute('data-audit', 'trig-name');
  inputs[1].setAttribute('data-audit', 'trig-pattern');
  inputs[2].setAttribute('data-audit', 'trig-resp');
  card.querySelector('i.fa-cog')?.closest('button')?.setAttribute('data-audit', 'trig-cog');
  return inputs.length;
})()`)

expect('1.2a: typing Trigger Name keeps focus on every char', await typeAndCheckFocus('trig-name', 'BootReply'), { droppedAt: -1, value: 'BootReply' })
expect('1.2b: typing Trigger Pattern keeps focus on every char', await typeAndCheckFocus('trig-pattern', 'NEED_HUMAN_TRIG'), { droppedAt: -1, value: 'NEED_HUMAN_TRIG' })
expect('1.2c: typing Trigger Response keeps focus on every char', await typeAndCheckFocus('trig-resp', 'echo TRIG_HUMAN_OK'), { droppedAt: -1, value: 'echo TRIG_HUMAN_OK' })

await clickElement('[data-audit="trig-cog"]')
await sleep(250)
await page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(a => /仅触发一次|once/.test(a.textContent || ''));
  if (item) item.setAttribute('data-audit', 'trig-once');
  return !!item;
})()`)
await clickElement('[data-audit="trig-once"]')
await sleep(250)
await page.shot(`${shotDir}/audit-2-triggers-cn.png`)

// =========================================================================
// 1.3 Highlight rules: real typing focus test + no black gear box
// =========================================================================
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /高亮|highlight/i.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  const sec = h?.parentElement;
  const toggle = sec?.querySelector('toggle');
  if (toggle) toggle.setAttribute('data-audit', 'hl-toggle');
  return !!h;
})()`)
await sleep(250)
await clickElement('[data-audit="hl-toggle"]')
await sleep(300)
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /高亮|highlight/i.test(e.textContent || ''));
  const sec = h.parentElement;
  const add = [...sec.querySelectorAll('button')].find(b => /新建规则|New rule/.test(b.textContent || ''));
  if (add) add.setAttribute('data-audit', 'hl-add');
  return !!add;
})()`)
await clickElement('[data-audit="hl-add"]')
await sleep(300)
await page.evaluate(`(() => {
  const rows = document.querySelectorAll('.rule-row');
  const last = rows[rows.length - 1];
  last?.querySelector('input[type="text"]')?.setAttribute('data-audit', 'hl-pattern');
  return !!last;
})()`)
expect('1.3: typing Highlight Rule pattern keeps focus on every char', await typeAndCheckFocus('hl-pattern', 'ERR_HUMAN'), { droppedAt: -1, value: 'ERR_HUMAN' })

// =========================================================================
// 1.4 AI Bridge settings: real toggle, real Port typing without restart thrash
// =========================================================================
await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /AI 终端桥接|AI terminal bridge/.test(e.textContent || ''));
  if (h) h.scrollIntoView({ block: 'start' });
  h?.parentElement?.querySelector('toggle')?.setAttribute('data-audit', 'ai-toggle');
  return !!h;
})()`)
await sleep(250)
await clickElement('[data-audit="ai-toggle"]')
await sleep(500)

await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /AI 终端桥接|AI terminal bridge/.test(e.textContent || ''));
  const sec = h.parentElement;
  const nums = sec.querySelectorAll('input[type="number"]');
  nums[0]?.setAttribute('data-audit', 'ai-port');
  const selects = sec.querySelectorAll('select');
  selects[0]?.setAttribute('data-audit', 'ai-access');
  selects[1]?.setAttribute('data-audit', 'ai-approval');
  const toggles = sec.querySelectorAll('toggle');
  toggles[1]?.setAttribute('data-audit', 'ai-auth-toggle');
  return true;
})()`)

// Type the port digit by digit; focus must NOT drop and the server must bind it on blur/Enter!
const portRes = await typeAndCheckFocus('ai-port', auditPort, { selectAll: true, charDelayMs: 60 })
await keyEnter()
// Click outside to trigger change event on number input
await page.evaluate(`document.querySelector('[data-audit="ai-port"]')?.blur()`)
await sleep(600)
const aiPortState = JSON.parse(await page.evaluate(`(() => {
  const a = (${tools}).aiBridge;
  return JSON.stringify({ running: a.running, port: a.listeningPort, err: a.lastError });
})()`))
expect(`1.4a: typing AI port digit-by-digit keeps focus and cleanly binds ${auditPort} on commit`, portRes.droppedAt === -1 && aiPortState.running && aiPortState.port === Number(auditPort) && !aiPortState.err, true)

// Turn off Bearer auth and set defaultAccess = 'write'
await clickElement('[data-audit="ai-auth-toggle"]')
await page.evaluate(`(() => {
  const sel = document.querySelector('[data-audit="ai-access"]');
  sel.value = 'write';
  sel.dispatchEvent(new Event('change'));
  return true;
})()`)
await sleep(400)
await page.shot(`${shotDir}/audit-3-ai-cn.png`)

// =========================================================================
// 2. Switch back to Terminal tab (real click on tab header)
// =========================================================================
await clickElement('tab-header:first-of-type')
await sleep(500)

// 2.1 Click Quick Command Bar button with real mouse -> runs both lines + returns focus to terminal!
await page.evaluate(`(() => {
  const qb = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  const btn = [...(qb?.querySelectorAll('button.quick-bar-btn') || [])].find(b => b.textContent.trim() === 'EditedCmd');
  if (btn) btn.setAttribute('data-audit', 'qbar-run-btn');
  return !!btn;
})()`)
await clickElement('[data-audit="qbar-run-btn"]')
await sleep(1100)
const afterQbar = await bufferText()
const focusAfterQbar = await page.evaluate(`document.activeElement?.tagName + ':' + (document.activeElement?.className || '')`)
expect('2.1a: clicking Quick Command Bar button ran multi-line command', afterQbar.includes('HUMAN_LINE_1') && afterQbar.includes('HUMAN_LINE_2'), true)
expect('2.1b: focus returned to terminal after clicking Quick Command Bar button (not stuck on button)', focusAfterQbar, f => !f.startsWith('BUTTON:'))

// 2.2 Compose bar: real typing -> click bookmark save -> real typing in Save modal -> Save
await page.evaluate(`(() => {
  const cb = [...document.querySelectorAll('session-tools-compose-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  cb.querySelector('textarea')?.setAttribute('data-audit', 'compose-ta');
  cb.querySelector('button.compose-save-quick')?.setAttribute('data-audit', 'compose-save');
  return true;
})()`)
const compRes = await typeAndCheckFocus('compose-ta', 'echo COMPOSE_${who:alice}', { charDelayMs: 30 })
expect('2.2a: typing in Compose Bar keeps focus on every char', compRes, { droppedAt: -1, value: 'echo COMPOSE_${who:alice}' })
await clickElement('[data-audit="compose-save"]')
await page.until(`!!document.querySelector('ngb-modal-window textarea')`, 20)
await sleep(250)
// Type name into auto-focused Name box
for (const ch of 'GreetWho') {
  await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
  await sleep(30)
}
await clickElement('ngb-modal-window button.btn-primary')
await sleep(400)

// 2.3 Click newly saved GreetWho button -> Placeholder modal -> real typing + uncheck Remember + Enter
await page.evaluate(`(() => {
  const qb = [...document.querySelectorAll('session-tools-quick-command-bar')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.left < window.innerWidth; });
  const btn = [...(qb?.querySelectorAll('button.quick-bar-btn') || [])].find(b => b.textContent.trim() === 'GreetWho');
  if (btn) btn.setAttribute('data-audit', 'qbar-greet');
  return !!btn;
})()`)
await clickElement('[data-audit="qbar-greet"]')
await page.until(`!!document.querySelector('ngb-modal-window #quick-placeholder-remember')`, 20)
await sleep(250)
const phLabel = await page.evaluate(`document.querySelector('ngb-modal-window label.form-label')?.textContent?.trim()`)
expect('2.3a: placeholder modal shows Chinese label with parameter name', phLabel, l => !!l && l.includes('who'))
// Type 'bob' replacing auto-selected 'alice', uncheck Remember, press Enter!
for (const ch of 'bob') {
  await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
  await sleep(40)
}
await clickElement('ngb-modal-window #quick-placeholder-remember')
await clickElement('ngb-modal-window button.btn-primary')
await sleep(900)
expect('2.3b: placeholder command ran with typed value bob and was NOT remembered', (await bufferText()).includes('COMPOSE_bob') && (await page.evaluate(`(${tools}).rememberedInputCount()`)) === 0, true)

// 2.4 Real keyboard typing into terminal fires Output Trigger (once!)
await page.focusTerminal()
for (const ch of 'cmd /c echo NEED_HUMAN_TRIG') {
  await page.send('Input.dispatchKeyEvent', { type: 'char', text: ch })
  await sleep(20)
}
await keyEnter()
await sleep(1600)
expect('2.4: real terminal output fired Output Trigger rule automatically', (await bufferText()).includes('TRIG_HUMAN_OK'), true)

// 2.5 Call the live MCP server on that port (no auth) + verify the Settings audit count updates LIVE!
const mcpResp = await fetch(`http://127.0.0.1:${auditPort}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_command', arguments: { command: 'echo MCP_LIVE_AUDIT', quietMs: 400 } } }),
})
const mcpJson = await mcpResp.json()
const mcpData = JSON.parse(mcpJson.result?.content?.[0]?.text || '{}')
expect(`2.5a: live MCP run_command on custom port ${auditPort} (no auth, omitted tabId) succeeded`, mcpData.status === 'settled' && mcpData.output?.includes('MCP_LIVE_AUDIT'), true)

// Switch back to Settings tab with real click and check audit counter updated LIVE without reload!
await clickElement('tab-header:nth-of-type(2)')
await sleep(500)
const liveAuditText = await page.evaluate(`(() => {
  const h = [...document.querySelectorAll('h3')].find(e => /AI 终端桥接|AI terminal bridge/.test(e.textContent || ''));
  const btn = [...(h?.parentElement?.querySelectorAll('button') || [])].find(b => /审计记录|audit log/.test(b.textContent || ''));
  if (btn) {
    btn.scrollIntoView({ block: 'center' });
    btn.setAttribute('data-audit', 'audit-toggle');
  }
  return btn?.textContent?.trim() || '';
})()`)
expect('2.5b: Settings audit log counter updated LIVE in NgZone (non-zero)', /\([1-9]\d*\)/.test(liveAuditText), true)
await clickElement('[data-audit="audit-toggle"]')
await sleep(300)
await page.shot(`${shotDir}/audit-4-auditlog-cn.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
