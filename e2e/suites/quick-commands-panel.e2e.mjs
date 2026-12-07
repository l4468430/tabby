// Real-mouse & real-keystroke E2E test for the non-blocking floating/dockable Quick Commands panel.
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

async function getRect (expr) {
  return page.evaluate(`(() => {
    const el = ${expr};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  })()`)
}

async function mouseClick (expr) {
  const rect = await getRect(expr)
  if (!rect || rect.w === 0 || rect.h === 0) {
    throw new Error(`mouseClick target not visible: ${expr} -> ${JSON.stringify(rect)}`)
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await sleep(220)
  return rect
}

async function typeText (text) {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(22)
  }
}

async function pressEnter () {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(160)
}

await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready); })()`, 60, 300)
await sleep(800)

// Ensure terminal open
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
await sleep(1000)

// 1. Click lightning bolt to open floating Quick Commands panel
const boltIdx = await page.evaluate(`(() => {
  const btns = [...document.querySelectorAll('button.btn-tab-bar')];
  return btns.findIndex(b => /快捷命令|Quick commands/.test(b.getAttribute('ng-reflect-ngb-tooltip') || b.title || ''));
})()`)
expect('FLT-1: Found lightning bolt toolbar button', boltIdx >= 0, true)
await mouseClick(`document.querySelectorAll('button.btn-tab-bar')[${boltIdx}]`)
await page.until(`!!document.querySelector('session-tools-quick-commands-panel:not(.d-none)')`, 20, 150)
await sleep(250)

const openInfo = await page.evaluate(`(() => {
  const p = document.querySelector('session-tools-quick-commands-panel');
  return {
    isFloating: p.classList.contains('host-floating'),
    hasBackdrop: !!document.querySelector('ngb-modal-backdrop'),
    items: [...p.querySelectorAll('.qcp-item-name')].map(e => e.textContent.trim()),
  };
})()`)
expect('FLT-2: Panel opens floating with NO blocking modal backdrop and shows quick commands', openInfo, info =>
  info.isFloating && !info.hasBackdrop && info.items.includes('echo-hello')
)
await page.shot(`${shotDir}/01-floating-idle.png`)

// 2. Click a quick command — must run in terminal AND keep panel open!
await mouseClick(`[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-item')].find(b => b.textContent.includes('echo-hello'))`)
await sleep(700)
const afterSend = await page.evaluate(`(() => {
  const p = document.querySelector('session-tools-quick-commands-panel');
  const tab = ng.getComponent(document.querySelector('session-tools-compose-bar')).tab;
  const buf = tab.frontend.xterm.buffer.active;
  let all = '';
  for (let i = 0; i < buf.length; i++) all += (buf.getLine(i)?.translateToString(true) || '') + '\\n';
  return {
    stillOpen: !p.classList.contains('d-none'),
    ranInTerminal: all.includes('HELLO_FROM_PANEL'),
  };
})()`)
expect('FLT-3: Clicking command runs it in terminal AND keeps panel open', afterSend, { stillOpen: true, ranInTerminal: true })

// 3. Drag the floating titlebar to move the panel
const beforeDrag = await getRect(`document.querySelector('session-tools-quick-commands-panel')`)
const titleRect = await getRect(`document.querySelector('session-tools-quick-commands-panel .qcp-titlebar .qcp-title')`)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: titleRect.x, y: titleRect.y })
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: titleRect.x, y: titleRect.y, button: 'left', clickCount: 1 })
await sleep(60)
await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: titleRect.x - 180, y: titleRect.y + 80, buttons: 1 })
await sleep(60)
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: titleRect.x - 180, y: titleRect.y + 80, button: 'left', clickCount: 1 })
await sleep(200)
const afterDrag = await getRect(`document.querySelector('session-tools-quick-commands-panel')`)
expect('FLT-4: Dragging titlebar repositions floating panel', { dx: Math.round(afterDrag.left - beforeDrag.left), dy: Math.round(afterDrag.top - beforeDrag.top) }, d =>
  d.dx < -100 && d.dy > 40
)
await page.shot(`${shotDir}/02-floating-dragged.png`)

// 4. Click Record WITHOUT closing panel, type directly into terminal (no extra click!), verify live count = 2
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-actions .btn-outline-danger')`)
await sleep(250)
const stillOpenRec = await page.evaluate(`!document.querySelector('session-tools-quick-commands-panel').classList.contains('d-none')`)
expect('FLT-5: Clicking Record keeps panel open and focuses terminal', stillOpenRec, true)

await typeText('echo FLOAT_REC_1')
await pressEnter()
await sleep(450)
await typeText('echo FLOAT_REC_2')
await pressEnter()
await sleep(500)

const recBadge = await page.evaluate(`(() => {
  const btns = [...document.querySelectorAll('session-tools-quick-commands-panel .qcp-actions button')];
  return btns.map(b => b.textContent.trim()).join(' | ');
})()`)
expect('FLT-6: Panel updates recording counter live to 2 while staying open', /2/.test(recBadge), true)
await page.shot(`${shotDir}/03-floating-recording.png`)

// 5. Click Stop -> Save modal opens ON TOP -> save -> new command appears in panel immediately
await mouseClick(`[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-actions button')].find(b => b.querySelector('.fa-stop'))`)
await page.until(`!!document.querySelector('ngb-modal-window textarea')`, 25, 150)
await sleep(250)
const prefilled = await page.evaluate(`document.querySelector('ngb-modal-window textarea').value`)
expect('FLT-7: Stop opens Save modal prefilled with both recorded lines', prefilled, 'echo FLOAT_REC_1\necho FLOAT_REC_2')

// Replace name cleanly and save
await page.evaluate(`(() => {
  const input = document.querySelector('ngb-modal-window input[type="text"]');
  input.focus();
  input.select();
})()`)
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
await page.send('Input.insertText', { text: 'float-macro' })
await sleep(150)
await mouseClick(`document.querySelector('ngb-modal-window .btn-primary')`)
await page.until(`!document.querySelector('ngb-modal-window')`, 25, 150)
await sleep(350)

const itemsAfterSave = await page.evaluate(`[...document.querySelectorAll('session-tools-quick-commands-panel .qcp-item-name')].map(e => e.textContent.trim())`)
expect('FLT-8: Newly saved macro appears immediately in open floating panel', itemsAfterSave.includes('float-macro'), true)

// 6. Click Dock button (fa-columns) -> docks cleanly inside app-root .content-row BELOW .tab-bar with zero overlap
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-columns').closest('button')`)
await sleep(350)
const dockMetrics = await page.evaluate(`(() => {
  const p = document.querySelector('session-tools-quick-commands-panel');
  const content = document.querySelector('app-root .content-row > .content');
  const tabBar = document.querySelector('app-root .tab-bar');
  const pr = p.getBoundingClientRect();
  const cr = content.getBoundingClientRect();
  const tr = tabBar.getBoundingClientRect();
  return {
    isDocked: p.classList.contains('host-docked'),
    inContentRow: p.parentElement === document.querySelector('app-root .content-row'),
    belowTabBar: Math.round(pr.top) >= Math.round(tr.bottom) - 1,
    nonOverlapping: Math.round(cr.right) <= Math.round(pr.left) + 1,
    panelW: Math.round(pr.width),
  };
})()`)
expect('FLT-9: Dock button docks panel below tab bar on right side without overlapping terminal or window controls', dockMetrics, m =>
  m.isDocked && m.inContentRow && m.belowTabBar && m.nonOverlapping && m.panelW >= 240
)
await page.shot(`${shotDir}/04-docked-right.png`)

// 7. Collapse in docked mode -> slim vertical strip
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-minus').closest('button')`)
await sleep(250)
const dockCollapsedRect = await getRect(`document.querySelector('session-tools-quick-commands-panel')`)
expect('FLT-10: Collapse in docked mode shrinks to slim right strip (<= 40px)', dockCollapsedRect.w <= 40, true)
await page.shot(`${shotDir}/05-docked-collapsed.png`)

// 8. Expand -> switch back to floating -> collapse floating into compact bar
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-dock-collapsed .fa-bolt').closest('button')`)
await sleep(250)
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-window-restore').closest('button')`)
await sleep(250)
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-minus').closest('button')`)
await sleep(250)
const floatCollapsedRect = await getRect(`document.querySelector('session-tools-quick-commands-panel')`)
expect('FLT-11: Collapse in floating mode shrinks to compact bar (height <= 50px)', floatCollapsedRect.h <= 50, true)
await page.shot(`${shotDir}/06-floating-collapsed.png`)

// 9. Close button hides panel; clicking lightning bolt opens it again
await mouseClick(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-times').closest('button')`)
await sleep(200)
const hiddenAfterClose = await page.evaluate(`document.querySelector('session-tools-quick-commands-panel').classList.contains('d-none')`)
await mouseClick(`document.querySelectorAll('button.btn-tab-bar')[${boltIdx}]`)
await sleep(250)
const visibleAgain = await page.evaluate(`!document.querySelector('session-tools-quick-commands-panel').classList.contains('d-none')`)
expect('FLT-12: Close hides panel and lightning bolt re-opens it cleanly', { hiddenAfterClose, visibleAgain }, { hiddenAfterClose: true, visibleAgain: true })

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
