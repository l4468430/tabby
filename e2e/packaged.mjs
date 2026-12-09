// Checks the packaged app: what an installer installs, from dist/win-unpacked, with its code minified
// and none of the debug information the development build has. It is started once with a profile of
// its own, and what it shows is read, driven by real clicks and real keystrokes.
//
//   node e2e/packaged.mjs [port]
//
// Two things a suite of e2e/suites takes for granted are not there in it: the way to the window
// through the debug port, and `ng`. The window is made with a corner of one pixel on the display, and
// taken off the screen through the app's own remote module as soon as its page is up. The serial
// plugin and the bridge of the session tools are checked for what the user has them for: a port is
// opened through the interface, and the MCP server is asked over HTTP.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from './cdp-lib.mjs'
import { systemLanguage } from './systemLanguage.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const port = Number(process.argv[2] || process.env.TABBY_TEST_PACKAGED_CDP_PORT || 9395)
const bridgePort = Number(process.env.TABBY_TEST_PACKAGED_PORT || 18444)
const exe = join(REPO, 'dist', 'win-unpacked', process.platform === 'win32' ? 'Tabby.exe' : 'tabby')
const out = join(tmpdir(), 'tabby-e2e', `packaged-${new Date().toISOString().replace(/[:.]/g, '-')}`)
const profile = join(out, 'profile')
const shots = join(out, 'shots')
/** The size the window is made with; a corner of it stays on the display until the page is up */
const PARKED = { width: 1280, height: 900 }
const CR = String.fromCharCode(13)
/** The language the interface is expected in: the system's own, as none is chosen */
const expectedLang = systemLanguage()
const chinese = /^zh/.test(expectedLang ?? '')

let failures = 0
let skipped = 0
const expect = (label, actual, ok) => {
    const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
    if (!passed) {
        failures++
    }
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
    if (!passed || process.env.VERBOSE) {
        console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
    }
}
const skip = why => {
    skipped++
    console.log(`SKIP  ${why}`)
}

if (process.platform !== 'win32') {
    console.error('e2e/packaged.mjs starts the Windows build: dist/win-unpacked/Tabby.exe')
    process.exit(2)
}
try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
    console.error(`Port ${port} answers already: another instance is listened to there. Choose another port.`)
    process.exit(2)
} catch {
    // nothing listens on the port: it is free
}
try {
    await fetch(`http://127.0.0.1:${bridgePort}/health`, { signal: AbortSignal.timeout(1500) })
    console.error(`Port ${bridgePort} answers already: the bridge could not be asked there. Choose another with TABBY_TEST_PACKAGED_PORT.`)
    process.exit(2)
} catch {
    // free
}
if (!expectedLang) {
    console.error('The language of this system is not one the app has, and which one it takes then is not told here: give it with TABBY_SYSTEM_LANG.')
    process.exit(2)
}

rmSync(profile, { recursive: true, force: true })
mkdirSync(profile, { recursive: true })
mkdirSync(shots, { recursive: true })
// no language is chosen: the interface is to follow the system's own. The bridge is on from the start.
// The session logs go to a folder of the profile's: at their default they would be written into the
// Documents folder of whoever runs this, among that one's own logs.
writeFileSync(join(profile, 'config.yaml'), `enableWelcomeTab: false
sessionTools:
  log:
    directory: ${JSON.stringify(join(profile, 'logs'))}
  aiBridge:
    enabled: true
    port: ${bridgePort}
    requireAuth: false
    defaultAccess: write
    approvalMode: never
`, 'utf8')
// where the app is told it last left its window: centred were none of it on a display, so a corner of
// one pixel is kept on the primary one, top left
writeFileSync(join(profile, 'window.json'), JSON.stringify({
    windowBoundaries: { x: 1 - PARKED.width, y: 1 - PARKED.height, width: PARKED.width, height: PARKED.height },
    maximized: false,
}), 'utf8')

const child = spawn(exe, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], {
    cwd: join(REPO, 'dist', 'win-unpacked'),
    env: { ...process.env, TABBY_CONFIG_DIRECTORY: profile },
    stdio: 'ignore',
})

const click = async expr => {
    const r = await page.evaluate(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
    if (!r) {
        throw new Error(`not on the page: ${expr}`)
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}
const type = async text => {
    for (const ch of text) {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
        await sleep(40)
    }
}
const enter = async () => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: CR })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}
const escape = async () => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}
const toolbarButton = index => `document.querySelectorAll('button.btn-tab-bar')[${index}]`
const shown = () => page.evaluate(`(() => ({
    compose: document.querySelector('session-tools-compose-bar textarea')?.placeholder ?? null,
    terminal: !!document.querySelector('app-root .xterm'),
    status: [...document.querySelectorAll('status-bar .status-bar-item')].map(i => i.textContent.replace(/\\s+/g, ' ').trim()),
    tabs: [...document.querySelectorAll('tab-header')].map(t => t.textContent.replace(/\\s+/g, ' ').trim()),
    buttons: document.querySelectorAll('button.btn-tab-bar').length,
    errors: [...document.querySelectorAll('.toast-error, .toast-danger')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
}))()`)
/** Asks the bridge over HTTP, as an MCP client does */
let nextId = 1
const rpc = async (method, params) => {
    const res = await fetch(`http://127.0.0.1:${bridgePort}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
        signal: AbortSignal.timeout(20000),
    })
    return (await res.json()).result
}
const call = async (name, args) => {
    const result = await rpc('tools/call', { name, arguments: args })
    if (result?.isError) {
        return { isError: true, text: result.content?.[0]?.text || '' }
    }
    try {
        return JSON.parse(result?.content?.[0]?.text || '{}')
    } catch {
        return { raw: result?.content?.[0]?.text }
    }
}

let page = null
let opened = null
try {
    page = await (async () => {
        for (let i = 0; i < 120; i++) {
            try {
                return await connect(port)
            } catch {
                await sleep(500)
            }
        }
        throw new Error(`the packaged app did not open port ${port}`)
    })()
    // off the screen as soon as there is a page to ask: through the app's own remote module, there being no way to its window through the debug port
    const place = await page.evaluate(`(() => { try { const r = require('@electron/remote'); const w = r.getCurrentWindow(); w.setBounds({ x: -4000, y: 100, width: ${PARKED.width}, height: ${PARKED.height} }); const d = r.screen.getPrimaryDisplay(); return JSON.stringify({ bounds: w.getBounds(), display: { width: d.bounds.width, height: d.bounds.height, scaleFactor: d.scaleFactor } }) } catch (e) { return JSON.stringify({ error: String((e && e.message) || e).slice(0, 200) }) } })()`)
    console.log('        the window and the display:', place)
    expect('PKG-0: the window is off the screen', JSON.parse(place), p => p.bounds?.x < -1000)

    // the bridge answers from a cold start, before anything is asked of the interface
    let health = null
    for (let i = 0; i < 20 && !health; i++) {
        try {
            const res = await fetch(`http://127.0.0.1:${bridgePort}/health`, { signal: AbortSignal.timeout(2000) })
            if (res.status === 200) {
                health = await res.json()
            }
        } catch {
            // not listening yet
        }
        if (!health) {
            await sleep(400)
        }
    }
    expect('PKG-1: the MCP server of the bridge is up in the packaged app from a cold start', health, h => h?.ok === true)

    for (let i = 0; i < 80; i++) {
        if (await page.evaluate(`!!document.querySelector('app-root tab-header, app-root button.btn-tab-bar')`).catch(() => false)) {
            break
        }
        await sleep(300)
    }
    await sleep(1500)
    // a terminal, opened with the first button of the toolbar if none came by itself
    if (!await page.evaluate(`!!document.querySelector('session-tools-compose-bar')`)) {
        await click(toolbarButton(0))
        for (let i = 0; i < 60; i++) {
            if (await page.evaluate(`!!document.querySelector('app-root .xterm')`)) {
                break
            }
            await sleep(300)
        }
    }
    await sleep(2000)

    let state = await shown()
    console.log('        shown:', JSON.stringify(state))
    expect('PKG-2: the packaged app starts, with a terminal and the compose bar of the session tools in it', state, s => s.terminal && s.tabs.length >= 1 && !!s.compose)
    // said as the system's language has it: not as the English source, unless that is the language
    expect(`PKG-3: with no language chosen, the interface follows the system, ${expectedLang} here`, state.compose, text => expectedLang === 'en-US' ? text === 'Type a command and press Enter; Shift+Enter for a new line' : chinese ? /^输入命令后回车/.test(text) : text !== 'Type a command and press Enter; Shift+Enter for a new line')

    // the settings: the last button of the toolbar
    await click(`[...document.querySelectorAll('button.btn-tab-bar')].at(-1)`)
    for (let i = 0; i < 40; i++) {
        if (await page.evaluate(`!!document.querySelector('settings-tab')`)) {
            break
        }
        await sleep(300)
    }
    await sleep(1200)
    const settings = await page.evaluate(`({ text: document.querySelector('settings-tab')?.textContent.replace(/\\s+/g, ' ') ?? '', search: document.querySelector('settings-tab .settings-search-box input')?.placeholder ?? null })`)
    expect('PKG-4: the settings open from the toolbar', settings.text.length > 200, true)
    if (chinese) {
        // among what they show: the search box, and a row translated in this fork
        expect(`PKG-5: the settings are in ${expectedLang}, with the search box and what was translated in this fork among them`, settings, s => s.search === '搜索设置…' && ['应用程序设置', '会话工具', '社区'].every(word => s.text.includes(word)))
    }
    await page.shot(join(shots, 'packaged-1-settings.png'))

    // back to the terminal: a command typed for real, and its output lit by the find dialog as the text is typed
    await click(`document.querySelector('tab-header')`)
    await sleep(700)
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 300 })
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 300, button: 'left', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300, button: 'left', clickCount: 1 })
    await sleep(400)
    await type('echo PKG_SMOKE_OK')
    await enter()
    await sleep(2000)
    // the find dialog is opened by the search button of the toolbar: the third from the end
    await click(`[...document.querySelectorAll('button.btn-tab-bar')].at(-3)`)
    for (let i = 0; i < 30; i++) {
        if (await page.evaluate(`!!document.querySelector('terminal-find-dialog input[type="text"]')`)) {
            break
        }
        await sleep(200)
    }
    await sleep(500)
    await type('PKG_SMOKE_OK')
    await sleep(900)
    // typed, not yet sought with Enter: the matches are lit as the text is typed, and their number is shown
    const counter = await page.evaluate(`document.querySelector('terminal-find-dialog .result-counter')?.textContent.trim() ?? null`)
    expect('PKG-6: a command typed for real runs in the packaged app, and its output is found by the find dialog as the text is typed', counter, text => !!text && /^\d+$/.test(text) && Number(text) >= 2)
    await page.shot(join(shots, 'packaged-2-find.png'))
    await escape()
    await sleep(500)

    // ------------------------------------------------------------ a serial port, opened through the interface
    const skipPorts = (process.env.TABBY_TEST_SERIAL_SKIP || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
    await click(toolbarButton(1))
    if (!await page.until(`!!document.querySelector('selector-modal')`, 30, 150)) {
        throw new Error('the picker of the profiles did not open from the second button of the toolbar')
    }
    await sleep(600)
    const pickerTitle = `((e.querySelector('.title') ?? e).textContent ?? '').trim()`
    const listed = await page.evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => ${pickerTitle})`)
    // the ports as the picker names them; one opened before is listed again among the recent ones, with its rate
    const ports = [...new Set(listed.map(title => /^COM\d+(?=\s|$)/i.exec(title)?.[0]).filter(Boolean))]
        .filter(portName => !skipPorts.includes(portName.toUpperCase()))
    console.log('        ports the picker lists:', JSON.stringify(listed.filter(t => /^COM\d+/i.test(t))), ' to try:', JSON.stringify(ports))
    if (!ports.length) {
        await escape()
        skip('PKG-7 and PKG-8: no serial port on this machine to open')
    } else {
        const serialTabs = `document.querySelectorAll('serial-tab').length`
        const lastSerialToolbar = `[...document.querySelectorAll('serial-tab')].at(-1)?.querySelector('terminal-toolbar')?.textContent ?? ''`
        const lastTabClose = `[...document.querySelectorAll('tab-header')].at(-1)`
        for (const portName of ports.slice(0, 6)) {
            const before = await page.evaluate(serialTabs)
            if (!await page.evaluate(`!!document.querySelector('selector-modal')`)) {
                await click(toolbarButton(1))
                await page.until(`!!document.querySelector('selector-modal')`, 30, 150)
                await sleep(500)
            }
            await click(`[...document.querySelectorAll('selector-modal .list-group-item')].find(e => /^${portName}(?=\\s|$)/i.test(${pickerTitle}))`)
            await sleep(900)
            // the baud rate is asked for unless this port was opened before: typed rather than clicked
            if (await page.evaluate(`!!document.querySelector('selector-modal')`)) {
                await type('115200')
                await sleep(300)
                await enter()
            }
            await page.until(`${serialTabs} > ${before}`, 40, 250)
            let open = false
            for (let i = 0; i < 30 && !open; i++) {
                // the toolbar of a serial tab says when it is connected: a way to disconnect, and the lines to set by hand
                open = /断开连接|中斷連線|Disconnect/.test(await page.evaluate(lastSerialToolbar))
                if (!open) {
                    await sleep(400)
                }
            }
            if (open) {
                opened = portName
                break
            }
            // it would not open: the tab is closed and the next port is tried
            await click(`[...(${lastTabClose}).querySelectorAll('button')].find(b => b.textContent.trim() === '\\u00d7')`)
            await sleep(900)
        }
        if (opened) {
            // the status bar reads its entries every half a second: it is given time to tell of the new tab
            const told = await page.until(`[...document.querySelectorAll('status-bar .status-bar-item')].some(i => i.textContent.includes(${JSON.stringify(opened)}))`, 24, 250)
            console.log(`        the status bar tells of the port: ${told}`)
            state = await shown()
            console.log('        with the port open:', JSON.stringify(state))
            expect('PKG-7: a serial port is opened through the picker, and its tab is named after the port and its rate', { tabs: state.tabs, status: state.status }, s => s.tabs.some(t => t.includes(`${opened} @ 115200`)) && s.status.some(t => t.includes(opened)))
            expect('PKG-8: and nothing is reported wrong', state.errors, list => list.length === 0)
            await page.shot(join(shots, 'packaged-3-serial.png'))
        } else {
            skip(`PKG-7 and PKG-8: none of the ports the picker lists would open (${ports.slice(0, 6).join(', ')})`)
        }
    }

    // ------------------------------------------------------------ the bridge, asked over HTTP
    const sessions = (await call('list_sessions', {})).sessions ?? []
    console.log('        the sessions the bridge lists:', JSON.stringify(sessions.map(s => JSON.stringify(s).slice(0, 160))))
    expect('PKG-9: the bridge lists the terminal', sessions.length >= 1, true)
    if (opened) {
        expect('PKG-10: and the serial tab, by the name of its port', sessions, list => list.some(s => JSON.stringify(s).includes(opened)))
    }
    const terminal = sessions.find(s => s.focused && !JSON.stringify(s).includes(opened ?? '\u0000')) ?? sessions[0]
    const run = await call('run_command', { tabId: terminal?.tabId, command: 'echo PKG_MCP_OK' })
    expect('PKG-11: run_command runs a command in the packaged app and brings its output back', run, r => r.status === 'settled' && /PKG_MCP_OK/.test(r.output ?? ''))
} catch (error) {
    console.log(`FAIL  the packaged app could not be checked: ${error.message}`)
    failures++
} finally {
    try { page?.close() } catch { /* none */ }
    try {
        const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) }).then(r => r.json())
        const ws = new WebSocket(version.webSocketDebuggerUrl)
        await new Promise(resolve => {
            ws.addEventListener('open', resolve, { once: true })
            setTimeout(resolve, 1000)
        })
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }))
        await sleep(1500)
        ws.close()
    } catch {
        // gone already
    }
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
}
console.log(`\ndone: ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`)
console.log(`profile and pictures: ${out}`)
process.exitCode = failures ? 1 : 0
