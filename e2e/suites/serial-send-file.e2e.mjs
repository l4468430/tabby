// Sending a file over the serial port with XMODEM and YMODEM, as U-Boot takes it, on a real COM
// port opened through the interface, with real mouse and keyboard: the menu of the toolbar, waiting
// for the device to ask, the progress shown, the keys typed meanwhile, how the sending ended, and
// the device having the file whole. The device is a program of its own, written in Python from the
// protocol (xymodemDevice.py, beside the unit tests).
//
// Nothing goes on the wire. What the session writes to the port is taken by the suite and given to
// the device over a pipe; what the device answers is given to the session as the port brings it.
// The file is picked through the app's own way of picking a file, which answers with one made here.
//
// The port is TABBY_TEST_SERIAL_CONTROL_PORT, COM1 unless set: the port of the motherboard, to
// which usually nothing is wired. A port named in TABBY_TEST_SERIAL_SKIP is never used.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)
const DEVICE = fileURLToPath(new URL('../../tabby-serial/test/xymodemDevice.py', import.meta.url))
const PYTHON = process.env.PYTHON || 'python'
const WANTED = (process.env.TABBY_TEST_SERIAL_CONTROL_PORT || 'COM1').toUpperCase()
/** The file as picked, and as the device must have it */
const NAME = 'u-boot.bin'
const SIZE = 2500

const SOH = 0x01, STX = 0x02, EOT = 0x04

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}
const skip = why => {
  console.log(`SKIP  ${why}`)
  page.close()
  console.log('\ndone: 0 failed')
  process.exit(0)
}

// a slow start leaves the page without its `ng` for a while: asked until the app is up, for a minute
if (!await page.until(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`, 200, 300)) {
  // the code of an instance that did not come up: e2e/regress.mjs starts it once more
  console.log('the app did not come up in a minute')
  page.close()
  process.exit(3)
}
await sleep(800)

const python = spawnSync(PYTHON, ['-c', 'import binascii'], { stdio: 'ignore' })
if (python.error || python.status !== 0) {
  skip(`Python is not to be run here (${PYTHON}), and the device that takes the file is written in it`)
}

// the last serial tab, as the serial suite has it
const TAB = `(() => { const els = document.querySelectorAll('serial-tab'); return els.length ? ng.getComponent(els[els.length - 1]) : null })()`
const click = async (expr, wait = 300) => {
  const r = await page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
  if (!r || !r.w || !r.h) throw new Error(`not visible: ${expr} -> ${JSON.stringify(r)}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await sleep(wait)
}
const typeText = async text => {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(25)
  }
}
const key = async (k, code, vk, text) => {
  const ev = { key: k, code, windowsVirtualKeyCode: vk }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, ...(text ? { text } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
  await sleep(300)
}
const openProfilePicker = async () => {
  const idx = await page.evaluate(`(() => { const root = ng.getComponent(document.querySelector('app-root')); return (root.leftToolbarButtons || []).findIndex(b => /配置|Profiles|connections/i.test(b.label || '')) })()`)
  await click(`document.querySelectorAll('button.btn-tab-bar')[${idx}]`)
  await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
  await sleep(400)
}
const pickerItems = () => page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item .title')].map(e => e.textContent.trim())`)

// ---- the port
if ((process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean).includes(WANTED)) {
  skip(`${WANTED} is named in TABBY_TEST_SERIAL_SKIP, and it is the only port this suite sends a file over`)
}
await openProfilePicker()
const listed = await pickerItems()
if (!listed.some(title => title.startsWith(WANTED))) {
  await key('Escape', 'Escape', 27)
  skip(`${WANTED} is not on this machine`)
}
await click(`document.querySelectorAll('selector-modal .list-group-item')[${listed.findIndex(title => title.startsWith(WANTED))}]`, 600)
// the baud rate is asked for unless this port was opened before
if (await page.until(`!!document.querySelector('selector-modal')`, 10, 150)) {
  await typeText('115200')
  await key('Enter', 'Enter', 13, '\r')
}
if (!await page.until(`(() => { const t = ${TAB}; return !!(t && t.session && t.session.open) })()`, 30, 250)) {
  const said = await page.evaluate(`(() => { const t = ${TAB}; if (!t || !t.frontend) return ''; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines.slice(-2).join(' | ').slice(0, 160) })()`)
  skip(`${WANTED} would not open: ${said}`)
}
await sleep(800)

// ---- what the interface says, in its language
const word = id => page.evaluate(`${TAB}.translate.instant(${JSON.stringify(id)})`)
const said = (id, params) => page.evaluate(`${TAB}.translate.instant(${JSON.stringify(id)}, ${JSON.stringify(params)})`)

/** The file's content, made the same way here and in the page */
const makeContent = length => {
  const out = Buffer.alloc(length)
  let state = 20261207
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    out[i] = (state >>> 16) & 0xff
  }
  for (let i = 0; i < length; i += 97) out[i] = 0x1a
  return out
}
const content = makeContent(SIZE)

/** The line between the app and a device: what the app writes to the port goes to the device, what the device says goes to the session */
const made = []
const lineTo = (protocol, flags, { pace = 0, asked = true } = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'tabby-e2e-xymodem-'))
  made.push(directory)
  const out = join(directory, 'received.bin')
  const child = spawn(PYTHON, [DEVICE, protocol, out, ...flags], { stdio: ['pipe', 'pipe', 'pipe'] })
  const line = {
    out, child, pace,
    // while shut, what the device says is held back: the app waits for the device to ask
    asked,
    given: 0,
    held: [],
    told: '',
    running: true,
    stopped: false,
    failed: null,
  }
  child.stdout.on('data', chunk => { line.held.push({ bytes: [...chunk], due: Date.now() + pace }) })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', text => { line.told += text })
  child.on('error', error => { line.failed = error })
  child.on('close', () => { line.running = false })
  // until the device is gone and has had all it said given on
  const pump = async () => {
    while (!line.stopped && (line.running || line.held.length)) {
      try {
        await turn(line)
      } catch (error) {
        line.failed = error
        break
      }
      await sleep(8)
    }
  }
  line.over = pump()
  return line
}
const turn = async line => {
  const count = await page.evaluate(`window.__xy.written.length`)
  if (count > line.given) {
    const bytes = await page.evaluate(`window.__xy.written.slice(${line.given})`)
    line.given = count
    line.child.stdin.write(Buffer.from(bytes))
  }
  while (line.asked && line.held.length && line.held[0].due <= Date.now()) {
    const { bytes } = line.held.shift()
    await page.evaluate(`(() => { const t = ${TAB}; t.session.emitOutput(Uint8Array.from(${JSON.stringify(bytes)})); return true })()`)
  }
}
/** What the device says of how it went, when it has said it and is gone */
const outcome = async line => {
  await Promise.race([line.over, sleep(25000)])
  const json = line.told.split('\n').find(text => text.startsWith('{'))
  return json ? JSON.parse(json) : null
}
const stopDevice = line => {
  line.stopped = true
  if (line.running) {
    line.child.kill()
  }
}

// ---- the page's side: the port's writes kept, the file picked
const install = () => page.evaluate(`(() => {
  const t = ${TAB};
  window.__xy = { written: [], pickedWith: null, closed: false };
  // what the session writes to the port is kept for the suite: nothing goes on the wire
  t.session.write = data => { for (const b of data) window.__xy.written.push(b) };
  // the file the user picks
  const bytes = (() => {
    const out = new Uint8Array(${SIZE}); let state = 20261207;
    for (let i = 0; i < out.length; i++) { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; out[i] = (state >>> 16) & 0xff }
    for (let i = 0; i < out.length; i += 97) out[i] = 0x1a
    return out
  })();
  t.platform.startUpload = async options => {
    window.__xy.pickedWith = { ...options }
    return [{ getName: () => ${JSON.stringify(NAME)}, getSize: () => bytes.length, readAll: async () => bytes, close () { window.__xy.closed = true } }]
  }
  return bytes.length
})()`)
await install()

const toolbarButtons = `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('terminal-toolbar button')]`
const sendButton = `${toolbarButtons}.find(b => /发送文件|傳送檔案|Send file/.test(b.textContent))`
const cancelButton = `[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('.transfer a')].find(a => /取消|Cancel/.test(a.textContent))`
const reconnectButton = `${toolbarButtons}.find(b => /重新连接|重新連線|Reconnect/.test(b.textContent))`
const terminal = `[...document.querySelectorAll('serial-tab .xterm-screen')].at(-1)`
/** Picks a way of sending from the menu, as a user does */
const send = async way => {
  await click(sendButton, 500)
  if (!await page.until(`!!document.querySelector('.dropdown-menu.show .dropdown-item')`, 20, 150)) throw new Error('the menu of sending did not open')
  await click(`[...document.querySelectorAll('.dropdown-menu.show .dropdown-item')].find(e => e.textContent.trim().startsWith(${JSON.stringify(way)}))`, 500)
}
const waitingWord = await word('Waiting for the device to ask for the file…')
const hintWord = await word('Keys are not sent while the file goes')
/** Whether the text tells that the file is sent, in however many seconds it took */
const tellsSent = async text => {
  const template = await said('{name} sent in {seconds} s', { name: NAME, seconds: 0 })
  const atZero = template.lastIndexOf('0')
  const before = template.slice(0, atZero)
  const after = template.slice(atZero + 1)
  const at = text.indexOf(before)
  if (at < 0) return false
  const rest = text.slice(at + before.length)
  const seconds = /^[\d.,]+/.exec(rest)?.[0]
  return !!seconds && rest.slice(seconds.length).startsWith(after)
}
const view = () => page.evaluate(`(() => {
  const el = [...document.querySelectorAll('serial-tab')].at(-1); const t = ng.getComponent(el);
  const bar = el.querySelector('.transfer');
  return {
    open: !!t.session?.open,
    transfer: !!t.transfer,
    phase: t.transferProgress?.phase ?? null,
    percent: t.transferPercent,
    barShown: !!bar && bar.getBoundingClientRect().width > 0,
    waitingShown: !!bar && [...bar.querySelectorAll('span')].some(s => s.textContent.includes(${JSON.stringify(waitingWord)})),
    progressShown: !!bar?.querySelector('.progress'),
    cancelShown: !!${cancelButton},
    sendShown: !!${sendButton},
    written: window.__xy.written.length,
  }
})()`)
const screen = () => page.evaluate(`(() => { const t = ${TAB}; if (!t?.frontend) return ''; const b = t.frontend.xterm.buffer.active; const lines = []; for (let i = 0; i < b.length; i++) { const s = (b.getLine(i)?.translateToString(true) || '').trim(); if (s) lines.push(s) } return lines.join('\\n') })()`)
const writtenSince = async from => Buffer.from(await page.evaluate(`window.__xy.written.slice(${from})`))
/** Until the sending is over: the tab has no transfer */
const untilOver = () => page.until(`(() => { const t = ${TAB}; return !t.transfer })()`, 200, 100)

/** What went over the line to the device, block by block as the protocol has it: each block checked with a CRC of two bytes, or with a sum of one */
const crc16 = data => {
  let crc = 0
  for (const byte of data) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}
const blocksOf = (bytes, check) => {
  const frames = []
  let i = 0
  while (i < bytes.length) {
    const type = bytes[i]
    if (type === EOT) {
      frames.push({ type: 'EOT' })
      i++
      continue
    }
    if (type !== SOH && type !== STX) return { frames, stray: i }
    const length = type === SOH ? 128 : 1024
    const number = bytes[i + 1]
    const data = bytes.subarray(i + 3, i + 3 + length)
    frames.push({
      type: type === SOH ? 'SOH' : 'STX',
      number,
      numbered: bytes[i + 2] === (~number & 0xff),
      // the check of the block is right: a CRC of two bytes, or a sum of one
      checked: check === 2 ? crc16(data) === ((bytes[i + 3 + length] << 8) | bytes[i + 4 + length]) : bytes[i + 3 + length] === (data.reduce((sum, b) => sum + b, 0) & 0xff),
      data,
    })
    i += 3 + length + check
  }
  return { frames, stray: -1 }
}

// ---- YMODEM: the file picked first, then the device asked for it
expect('SSF-1: the toolbar has a button to send a file while the port is open and nothing is sent', (await view()).sendShown, true)

await send('YMODEM')
expect('SSF-2: the menu of the toolbar sends by YMODEM: the file is picked through the app, asking for one file only and not for the list of file transfers', await page.evaluate(`window.__xy.pickedWith`), { multiple: false, quiet: true })

// the device says U-Boot's banner and asks, answers block 2 with NAK once, but is held back until the waiting is seen
const y = lineTo('ymodem', ['--banner', '--nak-after', '2'], { pace: 350, asked: false })
let v = await view()
expect('SSF-3: while the device has not asked, the toolbar says it is waited for, with a way out, and the button to send is gone', [v.transfer, v.phase, v.waitingShown, v.cancelShown, v.sendShown, v.progressShown], ([transfer, phase, waiting, cancel, send, progress]) => transfer && phase === 'waiting' && waiting && cancel && !send && !progress)
expect('SSF-4: nothing is on the port until the device asks', v.written, 0)
expect('SSF-5: the terminal is told what is sent and what is waited for', (await screen()).includes(await said('Sending {name} by {protocol}: waiting for the device to ask for it', { name: NAME, protocol: 'YMODEM' })), true)
expect('SSF-6: the file picked is not in the list of the app\'s file transfers', await page.evaluate(`ng.getComponent(document.querySelector('app-root')).activeTransfers.length`), 0)
await page.shot(`${shotDir}/send-file-1-waiting.png`)

// the command that has the device ask is typed for real, into the terminal, after the file was picked
await click(terminal, 300)
await typeText('loady')
await key('Enter', 'Enter', 13, '\r')
await sleep(300)
const typed = await writtenSince(0)
expect('SSF-7: what is typed while the device is waited for goes to the port, as the command that has it ask', typed.subarray(0, 5).toString(), 'loady')
const afterTyped = typed.length

y.asked = true
// as soon as the device has asked, the file goes
if (!await page.until(`(${TAB}).transferProgress?.phase === 'sending'`, 400, 15)) throw new Error('the device asking did not start the sending')
v = await view()
expect('SSF-8: once the device asks, the toolbar shows how the file goes, and still the way out', [v.transfer, v.phase, v.barShown, v.progressShown, v.cancelShown, v.sendShown], ([transfer, phase, bar, progress, cancel, send]) => transfer && phase === 'sending' && bar && progress && cancel && !send)

// a key typed for real while the file goes
await typeText('x')
await sleep(200)
expect('SSF-9: it is said in the terminal, once, that keys are not sent while the file goes', (await screen()).split(hintWord).length - 1, 1)
// with the first block taken by the device
await page.until(`(${TAB}).transferPercent >= 40`, 100, 50)
v = await view()
const going = await page.evaluate(`[...[...document.querySelectorAll('serial-tab')].at(-1).querySelectorAll('.transfer span')].map(s => s.textContent.trim()).join(' ')`)
expect('SSF-9a: the toolbar says how much of the file the device has taken, and how fast it goes', [v.phase, v.percent, going], ([phase, percent, text]) => phase === 'sending' && percent >= 40 && percent < 100 && text.startsWith(`${percent}% · `) && /[\d.,]+ \w+\/s$/.test(text))
await page.shot(`${shotDir}/send-file-2-sending.png`)

if (!await untilOver()) throw new Error('the sending by YMODEM did not end')
const yFacts = await outcome(y)
v = await view()
const yText = await screen()
expect('SSF-10: the device has the file whole, checked by a CRC of its own, and knows its name and size', yFacts && [yFacts.result, yFacts.name, yFacts.size, yFacts.bytes, yFacts.blocks], ['done', NAME, SIZE, SIZE, 3])
expect('SSF-11: the file the device wrote is the file that was picked', readFileSync(y.out).equals(content), true)
expect('SSF-12: the toolbar is as it was: nothing is sent, the button to send is back', [v.transfer, v.sendShown, v.barShown], [false, true, false])
expect('SSF-13: the terminal is told the file is sent, and in what time', await tellsSent(yText), true)
expect('SSF-14: what the device said before it asked is on the terminal as it was said', yText.includes('## Ready for binary (ymodem) download to 0x47800000 at 115200 bps...') && yText.includes('Using CRC checks; Continue means go on'), true)
expect('SSF-15: the file picked is let go of once it is read', await page.evaluate(`window.__xy.closed`), true)

const { frames, stray } = blocksOf(await writtenSince(afterTyped), 2)
expect('SSF-16: from where the file goes, nothing but the protocol is on the port: a key typed meanwhile is not', stray, -1)
expect('SSF-17: the header, the file in three long blocks with the second said over once, the end said twice, and the header that names no file', frames.map(f => f.type === 'EOT' ? [f.type] : [f.type, f.number]), [['SOH', 0], ['STX', 1], ['STX', 2], ['STX', 2], ['STX', 3], ['EOT'], ['EOT'], ['SOH', 0]])
expect('SSF-18: every block is numbered with the complement of its number, and its CRC is right', frames.filter(f => f.type !== 'EOT').every(f => f.numbered && f.checked), true)
expect('SSF-19: the header says the name and the size; the data is the file, and the last header names no file', [frames[0].data.subarray(0, NAME.length + 1 + String(SIZE).length).toString(), Buffer.concat([frames[1].data, frames[2].data, frames[4].data]).subarray(0, SIZE).equals(content), frames[7].data.every(b => b === 0)], [`${NAME}\0${SIZE}`, true, true])

// ---- XMODEM, as the device asks for it: with a checksum
await install()
const x = lineTo('xmodem', ['--checksum'])
await send('XMODEM')
if (!await untilOver()) throw new Error('the sending by XMODEM did not end')
const xFacts = await outcome(x)
v = await view()
expect('SSF-20: by XMODEM the device has the file, checked by a checksum, padded to its last block', xFacts && [xFacts.result, xFacts.crc, xFacts.blocks], ['done', false, 20])
expect('SSF-21: the file the device wrote by XMODEM is the file that was picked, padded with ^Z', [readFileSync(x.out).subarray(0, SIZE).equals(content), [...readFileSync(x.out).subarray(SIZE)].every(b => b === 0x1a), readFileSync(x.out).length], [true, true, 2560])
const xStream = blocksOf(await writtenSince(0), 1)
expect('SSF-22: twenty short blocks numbered from 1, each with the sum of its bytes, and the end; nothing else', [xStream.stray, xStream.frames.length, xStream.frames.slice(0, 20).map(f => [f.type, f.number]), xStream.frames.at(-1).type, xStream.frames.every(f => f.type === 'EOT' || (f.numbered && f.checked))], [-1, 21, Array.from({ length: 20 }, (_, i) => ['SOH', i + 1]), 'EOT', true])
expect('SSF-23: the terminal is told it is sent by XMODEM', await tellsSent(await screen()), true)

// ---- cancelled from the toolbar while the device is waited for
await install()
const cancelled = lineTo('ymodem', [], { asked: false })
await send('YMODEM')
if (!await page.until(`(${TAB}).transferProgress?.phase === 'waiting'`, 30, 100)) throw new Error('no waiting to cancel')
await click(cancelButton, 400)
const ended = await untilOver()
stopDevice(cancelled)
v = await view()
expect('SSF-24: a real click on the way out ends the waiting at once, and the toolbar is as it was', [ended, v.transfer, v.sendShown, v.written], [true, false, true, 0])
expect('SSF-25: the terminal is told the sending was cancelled', (await screen()).includes(await said('Sending {name} was cancelled', { name: NAME })), true)

// ---- the device refuses the file
await install()
const refusing = lineTo('ymodem', ['--cancel-after', '1'])
await send('YMODEM')
if (!await untilOver()) throw new Error('the sending the device refused did not end')
stopDevice(refusing)
v = await view()
expect('SSF-26: a device that says CAN twice has the sending ended, and the toolbar is as it was', [v.transfer, v.sendShown, (await outcome(refusing))?.result], [false, true, 'cancelled by the device'])
expect('SSF-27: the terminal is told the device refused the file', (await screen()).includes(await said('The device refused {name}', { name: NAME })), true)
expect('SSF-28: no more of the file went to the port than the device took before it refused', (await writtenSince(0)).length, 133 + 1029)

// ---- the port reconnects while a file is waited for
await install()
const left = lineTo('ymodem', [], { asked: false })
await send('YMODEM')
if (!await page.until(`(${TAB}).transferProgress?.phase === 'waiting'`, 30, 100)) throw new Error('no waiting to reconnect over')
await click(reconnectButton, 500)
const reconnected = await page.until(`(() => { const t = ${TAB}; return !t.transfer && !!t.session?.open })()`, 80, 150)
stopDevice(left)
v = await view()
expect('SSF-29: a real click on reconnect ends the sending, and the port is open again with the toolbar as it was', [reconnected, v.transfer, v.open, v.sendShown], [true, false, true, true])
expect('SSF-30: the terminal is told the sending was cancelled, not that it went on', (await screen()).includes(await said('Sending {name} was cancelled', { name: NAME })), true)

await page.shot(`${shotDir}/send-file-3-after.png`)
for (const line of [y, x, cancelled, refusing, left]) stopDevice(line)
for (const directory of made) {
  rmSync(directory, { recursive: true, force: true })
}
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
