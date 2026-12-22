// A right click made on another tab while the menu of one is open opens that tab's menu, as it does
// on Windows. On Linux, Chromium gives the menu the press of that click: it closes the menu with it
// and tells the page nothing of the press, as other Linux programs do not either, so that the click
// only closed the menu, and a second one was needed. The release of the click comes to the page all
// the same, and the right click is made where it ended.
//
// The system's menus cannot be reached through the DevTools protocol, and nor can the compositor's
// giving the menu a press: both are stood in for. The app pops a menu up as it does, and the suite
// shows it in its place, closing it as the user would have; and a click made while it is open comes
// as the page gets it: the press nowhere, the release where the click was made.
import { TAB, connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const FE = `${TAB}.frontend`

/** Longer than a click lasts: a menu closed that long ago is no menu closed just now */
const A_CLICK_MS = 700

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// a slow start leaves the page without its `ng` for a while: asked until the app is up, for a minute
if (!await page.until(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`, 200, 300)) {
  console.log('the app did not come up in a minute')
  page.close()
  process.exit(3)
}
if (!await page.until(`(() => { const t = ${TAB}; return !!(t && t.frontend && t.frontend.xterm && t.session && t.session.open) })()`, 80, 250)) {
  throw new Error('the terminal session never opened')
}
await sleep(1500)

const point = async expr => JSON.parse(await page.evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }) })()`))
const mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
const leftClick = async (x, y) => {
  await mouse('mouseMoved', x, y)
  await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 })
}
/** A right click made for real: the button going down, and up again right after */
const rightClick = async (x, y) => {
  await mouse('mouseMoved', x, y)
  await mouse('mousePressed', x, y, { button: 'right', buttons: 2, clickCount: 1 })
  await mouse('mouseReleased', x, y, { button: 'right', buttons: 0, clickCount: 1 })
}
/**
 * What the page gets of a click made while a menu is open: the menu is closed by the press, which
 * the page is not told of, and the button comes up where the click was made. `button` is right or
 * left, and `afterMs` lets the button stay down as long as a click does.
 */
const clickWhileMenuOpen = async (button, x, y, afterMs = 80) => {
  await page.evaluate(`(() => { window.__closeMenu?.(); return true })()`)
  await sleep(afterMs)
  await mouse('mouseReleased', x, y, { button, buttons: 0 })
}

// ------------------------------------------------------------ a second tab, opened as a user does
const newTab = await page.evaluate(`(() => {
  const root = ng.getComponent(document.querySelector('app-root'))
  const label = (root.leftToolbarButtons || []).find(b => /new|terminal|新建|终端/i.test(b.label || ''))?.label
  const button = [...document.querySelectorAll('app-root button.btn-tab-bar')].find(b => (b.getAttribute('ng-reflect-ngb-tooltip') || '') === label)
  if (!button) return null
  const r = button.getBoundingClientRect()
  return { label, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
})()`)
if (!newTab) throw new Error('no button of the toolbar opens a new terminal')
await leftClick(newTab.x, newTab.y)
// the header of the new tab comes in narrow and grows as the tab is made: waited until it is laid out and its session is up
if (!await page.until(`(() => { const h = document.querySelectorAll('tab-header')[1]; if (!h || h.getBoundingClientRect().width < 100) return false; const t = ng.getComponent(h)?.tab?.getFocusedTab?.(); return !!(t && t.session?.open) })()`, 60, 250)) throw new Error('the second tab did not open')
await sleep(500)

// ------------------------------------------------------------ the system's menus, shown by the suite
await page.evaluate(`(() => {
  const headers = [...document.querySelectorAll('tab-header')];
  window.__first = headers[0]; window.__second = headers[1];
  // which header a context menu is asked on, as the click that asks for it lands
  document.addEventListener('contextmenu', event => {
    const header = event.target?.closest?.('tab-header');
    window.__askedOn = header === window.__first ? 'first tab' : header === window.__second ? 'second tab' : header ? 'another tab' : 'no tab header';
  }, true);
  window.__menus = [];
  ${TAB}.platform.popUpMenu = menu => {
    window.__menus.push({ on: window.__askedOn, items: menu.items.length });
    return new Promise(resolve => { window.__closeMenu = () => { window.__closeMenu = null; resolve() } });
  };
  return true
})()`)
const menus = () => page.evaluate(`window.__menus`)
/** The menu number `count` the app popped up, waited for until it is; null where it never was, in six seconds */
const menuAsked = async count => (await page.until(`window.__menus.length >= ${count}`, 60, 100)) ? (await menus())[count - 1] : null
const FIRST = `window.__first.querySelector('.name')`
const SECOND = `window.__second.querySelector('.name')`
const first = await point(FIRST)
const second = await point(SECOND)

// ------------------------------------------------------------ the menu of a tab, then a right click on another tab
await rightClick(first.x, first.y)
let menu = await menuAsked(1)
if (!menu || !await page.until(`!!window.__closeMenu`, 10, 100)) throw new Error('the right click on a tab asked for no menu: the rest cannot be checked')
expect('MENU-1: a right click made for real on a tab asks for its menu', [menu.on, menu.items], ([on, items]) => on === 'first tab' && items >= 5)
await clickWhileMenuOpen('right', second.x, second.y)
menu = await menuAsked(2)
expect('MENU-2: a right click on another tab while that menu is open asks for the menu of that tab, of the one click', menu?.on ?? null, on => on === 'second tab')
if (!menu) {
  console.log('        the rest is not checked: the click made while the menu was open was not passed on')
  page.close()
  console.log(`\ndone: ${failures} failed`)
  process.exit(failures ? 1 : 0)
}

// ------------------------------------------------------------ what is no such click
// Escape closes the menu: no button comes up behind it
await page.evaluate(`(() => { window.__closeMenu?.(); return true })()`)
await sleep(A_CLICK_MS)
expect('MENU-3: a menu closed with nothing coming up after it opens no other', (await menus()).length, 2)

// the menu again, dismissed by a left click on another tab: that one is not a right click
await rightClick(first.x, first.y)
menu = await menuAsked(3)
expect('MENU-4: the menu is asked for again on a right click', menu?.on ?? null, on => on === 'first tab')
await clickWhileMenuOpen('left', second.x, second.y)
await sleep(400)
expect('MENU-5: a left click that dismisses the menu is not made a right click of: no menu comes of it', (await menus()).length, 3)

// the release of the click that opened the menu, coming to the page after the menu was opened
await mouse('mouseMoved', first.x, first.y)
await mouse('mousePressed', first.x, first.y, { button: 'right', buttons: 2, clickCount: 1 })
menu = await menuAsked(4)
await mouse('mouseReleased', first.x, first.y, { button: 'right', buttons: 0, clickCount: 1 })
await page.evaluate(`(() => { window.__closeMenu?.(); return true })()`)
await sleep(400)
expect('MENU-6: the release of the click that opened the menu is not taken for a click that dismissed one', (await menus()).length, 4)

// ------------------------------------------------------------ from the menu of the terminal to the menu of a tab
const screen = await point(`(${FE}).xterm.element.querySelector('.xterm-screen')`)
await rightClick(screen.x, screen.y)
menu = await menuAsked(5)
expect('MENU-7: a right click made for real in the terminal asks for its menu', [menu?.on ?? null, menu?.items ?? 0], ([on, items]) => on === 'no tab header' && items >= 3)
await clickWhileMenuOpen('right', second.x, second.y)
menu = await menuAsked(6)
expect('MENU-8: a right click on a tab while the menu of the terminal is open asks for the menu of that tab', menu?.on ?? null, on => on === 'second tab')
await page.evaluate(`(() => { window.__closeMenu?.(); return true })()`)

await page.shot(`${shotDir}/menu-elsewhere.png`)
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
