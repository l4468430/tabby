// The menu of a tab and the menu of the terminal are asked for at once on a right click made for
// real. Each is made up of what every provider of its entries gives, and some of them ask for the
// profiles, twice over for the menu of a tab; among the profiles there is one for each serial port of
// the machine, and listing the ports takes half a second on a Linux machine with many tty devices.
// The menu of a tab was asked for about a second after the click on such a machine.
//
// The ports as last found are given now to whoever asks for them as known, and are looked for again
// meanwhile where what was found is old. That is checked too: looked for again after a while, and a
// port that came in the meantime is among the profiles at the next asking.
//
// A device cannot be plugged in by a test: a port of a moment stands in for one, added to what the
// listing of the ports gives. None of the ports is opened here.
import { TAB, connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const FE = `${TAB}.frontend`

/** Within this a menu is asked for at once on the first click after the app came up, the slowest one: a wait is noticed from about that long on */
const AT_ONCE_MS = 500
/** Within this on every click after: the app is warm by then, and what is left is the ps run for the current process */
const AT_ONCE_AGAIN_MS = 300
/** Within this the profiles are given when they wait for no listing of the ports */
const WITHOUT_A_LISTING_MS = 150
/** Longer than the ports are taken as known once they were found, see PORTS_KNOWN_LIFETIME */
const IDLE_MS = 2600
/** Within this a look for the ports, and the saying of what it found, is over */
const LOOKED_WITHIN_MS = 2000
/** Names for a port of a moment, in the order they are taken: none is the start of a port's name, nor started by one */
const NAMES = ['!MENU0', '!MENU00', '!MENU000']

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
const skipped = what => {
  console.log(`SKIP  ${what}`)
  page.close()
  process.exit(0)
}
/** What a check says of a menu that came, or did not */
const askedAfter = ms => (ms === null ? 'not within six seconds' : `${ms} ms after the click`)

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

// showing the menu is replaced by taking down what it holds and how long it took to be asked for,
// counted from the right button going down
await page.evaluate(`(() => {
  const t = ${TAB};
  window.__menu = null; window.__menuTook = null; window.__buttonDownAt = null;
  document.addEventListener('mousedown', e => { if (e.button === 2) window.__buttonDownAt = performance.now() }, true);
  t.platform.popupContextMenu = items => {
    window.__menu = items.map(i => ({ label: i.label, type: i.type, submenu: i.submenu?.map(s => s.label) ?? null }));
    window.__menuTook = performance.now() - window.__buttonDownAt;
  };
  return true;
})()`)

/** The header of the tab the terminal shown belongs to: the header is of what holds it in the tab bar */
const HEADER = `[...document.querySelectorAll('tab-header')].find(h => ng.getComponent(h)?.tab === ${TAB}.topmostParent)`
const point = async expr => JSON.parse(await page.evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }) })()`))
const mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
/**
 * A right click made for real where `expr` is: the button going down and up. How many milliseconds
 * after the click the menu was asked for, and the menu; null when none was within six seconds.
 */
const rightClick = async expr => {
  const r = await point(expr)
  await page.evaluate(`(() => { window.__menu = null; window.__menuTook = null; return true })()`)
  await mouse('mouseMoved', r.x, r.y)
  await mouse('mousePressed', r.x, r.y, { button: 'right', buttons: 2, clickCount: 1 })
  await mouse('mouseReleased', r.x, r.y, { button: 'right', buttons: 0, clickCount: 1 })
  if (!await page.until(`!!window.__menu`, 40, 150)) return null
  return { ms: Math.round(await page.evaluate(`window.__menuTook`)), menu: await page.evaluate(`window.__menu`) }
}
const label = (menu, text) => menu.findIndex(i => i.label === text)

// the entry that opens a terminal from one of the local profiles, which are asked for as the menu is
const newWithProfile = await page.evaluate(`${TAB}.translate.instant('New with profile')`)
/** Of a menu: how many entries it has, where the one named `text` is, and how many profiles it offers */
const offers = (menu, text) => {
  const at = label(menu, text)
  return [menu.length, at, at >= 0 ? menu[at].submenu?.length ?? 0 : -1]
}

// ------------------------------------------------------------ the menu of a tab's header
let clicked = await rightClick(HEADER)
expect(`MENU-1: a right click made for real on the header of a tab asks for its menu at once (${askedAfter(clicked?.ms ?? null)})`, clicked?.ms ?? null, ms => ms !== null && ms <= AT_ONCE_MS)
expect('MENU-2: and the menu is whole: it has entries, and the one that opens a terminal from a profile has profiles to offer', clicked ? offers(clicked.menu, newWithProfile) : null, ([count, at, offered]) => count >= 5 && at >= 0 && offered >= 1)
clicked = await rightClick(HEADER)
expect(`MENU-3: and again on the click right after (${askedAfter(clicked?.ms ?? null)})`, clicked?.ms ?? null, ms => ms !== null && ms <= AT_ONCE_AGAIN_MS)

// ------------------------------------------------------------ the menu of the terminal
clicked = await rightClick(`(${FE}).xterm.element.querySelector('.xterm-screen')`)
expect(`MENU-4: a right click made for real in the terminal asks for its menu at once (${askedAfter(clicked?.ms ?? null)})`, clicked?.ms ?? null, ms => ms !== null && ms <= AT_ONCE_AGAIN_MS)
expect('MENU-5: and that menu has entries', clicked?.menu?.length ?? null, count => count >= 3)

// ------------------------------------------------------------ the serial ports, among the profiles without a wait
// the services are had from what the providers of the menu hold
const hasSerial = await page.evaluate(`(() => {
  const providers = ng.getComponent(${HEADER})?.contextMenuProviders ?? [];
  window.__profilesService = providers.find(p => p.constructor.name === 'NewTabContextMenu')?.profilesService;
  window.__serial = window.__profilesService?.getProviders().find(x => x.id === 'serial')?.serial ?? null;
  return !!window.__serial
})()`)
if (!hasSerial) skipped('no serial ports are listed on this platform')

/** The ports a profile is made for, as what asks for them has them now */
const portProfiles = () => page.evaluate(`window.__profilesService.getProfiles().then(ps => ps.filter(p => p.type === 'serial' && p.isBuiltin && String(p.id).startsWith('serial:port-')).map(p => p.options.port).sort())`)
const real = await page.evaluate(`(async () => (await window.__serial.listPortsNow()).map(x => x.name).sort())()`)
expect('PORTS-1: there is a profile for each port of the machine, and for no other', [await portProfiles(), real], ([ports, listed]) => JSON.stringify(ports) === JSON.stringify(listed))

// asked for five times over, each asking is over long before a listing of the ports would be
const askings = await page.evaluate(`(async () => { const out = []; for (let i = 0; i < 5; i++) { const t = performance.now(); await window.__profilesService.getProfiles(); out.push(Math.round(performance.now() - t)) } return out })()`)
expect(`PORTS-2: asking for the profiles waits for no listing of the ports, asked for five times over (${askings.join(', ')} ms)`, askings, times => times.length === 5 && times.every(ms => ms >= 0 && ms <= WITHOUT_A_LISTING_MS))

// the ports of a moment, added to what the listing gives; and how many listings were made
await page.evaluate(`(() => {
  window.__ofAMoment = []; window.__listings = 0;
  const real = window.__serial.listPortsNow.bind(window.__serial);
  window.__serial.listPortsNow = async () => { window.__listings++; return [...await real(), ...window.__ofAMoment.map(name => ({ name }))] };
  return true
})()`)
const listings = () => page.evaluate(`window.__listings`)
const PLUGGED = NAMES.find(name => real.every(port => !port.startsWith(name) && !name.startsWith(port)))

// left alone for longer than the ports are taken as known: the menu is asked for at once all the same
await sleep(IDLE_MS)
const before = await listings()
clicked = await rightClick(HEADER)
const lookedAgain = await page.until(`window.__listings > ${before}`, 20, 100)
expect(`PORTS-3: after ${IDLE_MS / 1000} s without a look, the menu of a tab is asked for at once still (${askedAfter(clicked?.ms ?? null)})`, clicked?.ms ?? null, ms => ms !== null && ms <= AT_ONCE_AGAIN_MS)
expect('PORTS-4: and the ports are looked for again meanwhile', lookedAgain, true)

// a port that came in the meantime, while nobody looked: among the profiles at the asking after the
// look that the next asking makes. Told whether the first asking had it, and after how long one did
await page.evaluate(`(() => { window.__ofAMoment = [${JSON.stringify(PLUGGED)}]; return true })()`)
await sleep(IDLE_MS)
const came = await page.evaluate(`(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const has = async () => (await window.__profilesService.getProfiles()).some(p => p.type === 'serial' && p.options.port === ${JSON.stringify(PLUGGED)});
  const start = Date.now();
  const first = await has();
  let after = null;
  while (after === null && Date.now() - start < ${LOOKED_WITHIN_MS}) { await wait(100); if (await has()) after = Date.now() - start }
  return [first, after]
})()`)
expect(`PORTS-5: a port plugged in while nobody looked is among the profiles within a look of the next asking: ${PLUGGED}`, came, ([, after]) => after !== null)
await page.shot(`${shotDir}/menu-at-once.png`)

page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
