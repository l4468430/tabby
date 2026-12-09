// Starts the app once with a profile of its own and its window kept out of sight, and runs the given
// suites in it one after another; the app is ended in any case. The window shows a corner of one
// pixel until its page is up, and is off the screen from then on.
//
//   node e2e/run.mjs <debugPort> <profileDir> <shotDir> <suite...>
//
// A suite is a script that takes the port and the folder for its pictures, and answers with its exit
// code. The profile folder is made anew: the instance starts from an almost empty config.yaml, with
// TABBY_TEST_CONFIG (YAML) merged into it, in the language TABBY_TEST_LANG names. Nothing of the
// user's own instance is touched: another profile, another folder, and a port that answers already
// is refused, not used. The session logs of the instance go to a folder of its own: at their default
// they would be written into the Documents folder of whoever runs this, among that one's own logs.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dump as dumpYAML, load as loadYAML } from 'js-yaml'
import { connect } from './cdp-lib.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const [portStr, profileArg, shotsArg, ...suites] = process.argv.slice(2)
const port = Number(portStr)
// made absolute: the app is started from the root of the repository, and would take a relative one from there
const profileDir = resolve(profileArg ?? join(tmpdir(), 'tabby-e2e', 'profile'))
const shotDir = resolve(shotsArg ?? join(tmpdir(), 'tabby-e2e', 'shots'))
const START_FAILED = 3
/** The size the window is made with, and kept at once it is off the screen */
const PARKED = { width: 1280, height: 900 }

if (!port || !suites.length) {
    console.error('Use: node e2e/run.mjs <debugPort> <profileDir> <shotDir> <suite...>')
    process.exit(2)
}
const electronCli = join(REPO, 'node_modules', 'electron', 'cli.js')
if (!existsSync(electronCli)) {
    console.error('The dependencies are not installed: run `yarn` first.')
    process.exit(2)
}
try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
    console.error(`Port ${port} answers already: another instance is listened to there. Choose another port.`)
    process.exit(2)
} catch {
    // nothing listens on the port: it is free
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

rmSync(profileDir, { recursive: true, force: true })
mkdirSync(profileDir, { recursive: true })
mkdirSync(shotDir, { recursive: true })
// What is given for the suite, over what every instance starts with. Given twice at the same level, a
// key is refused by the app, so the two are merged here rather than written one after the other.
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value)
const merge = (under, over) => {
    const merged = { ...under }
    for (const [key, value] of Object.entries(over)) {
        merged[key] = isRecord(under?.[key]) && isRecord(value) ? merge(under[key], value) : value
    }
    return merged
}
const extraConfig = process.env.TABBY_TEST_CONFIG || ''
let given = {}
if (extraConfig.trim()) {
    try {
        given = loadYAML(extraConfig)
    } catch (error) {
        console.error(`TABBY_TEST_CONFIG is not YAML: ${error.message}`)
        process.exit(2)
    }
    if (!isRecord(given)) {
        console.error('TABBY_TEST_CONFIG is to be a mapping, one key over another')
        process.exit(2)
    }
}
const config = merge({
    enableWelcomeTab: false,
    sessionTools: { log: { directory: join(profileDir, 'logs') } },
}, given)
// an empty TABBY_TEST_LANG leaves no language in the config: the app takes the system's own
if (process.env.TABBY_TEST_LANG) {
    config.language = process.env.TABBY_TEST_LANG
}
writeFileSync(join(profileDir, 'config.yaml'), dumpYAML(config, { lineWidth: -1, sortKeys: false }), 'utf8')
// Where the app is told it last left its window. It makes the window where that was, unless none of it
// is on a display, when it centres it: so a corner of one pixel is kept on the primary one, top left,
// until the page is up and moveOffScreen() takes the window off the screen altogether.
writeFileSync(join(profileDir, 'window.json'), JSON.stringify({
    windowBoundaries: { x: 1 - PARKED.width, y: 1 - PARKED.height, width: PARKED.width, height: PARKED.height },
    maximized: false,
}), 'utf8')

const logFd = openSync(join(profileDir, 'electron.log'), 'w')
const child = spawn(process.execPath, [
    electronCli,
    'app',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
], {
    cwd: REPO,
    env: { ...process.env, TABBY_DEV: '1', TABBY_CONFIG_DIRECTORY: profileDir },
    stdio: ['ignore', logFd, logFd],
})

/**
 * Takes the window off the screen as soon as the page can be asked: through the app's own remote
 * module, as the way to a window that the debug port gives is not there in every build (it did
 * nothing in this one). Tells where the window is, or null when it could not be moved, when its
 * corner of one pixel stays on the display.
 */
async function moveOffScreen () {
    let page = null
    try {
        page = await connect(port)
        const where = { x: -4000, y: 100, ...PARKED }
        let bounds = null
        // the page is not ready to be asked the moment it is listed
        for (let i = 0; i < 60 && !bounds; i++) {
            bounds = await page.evaluate(`(() => { try { const w = require('@electron/remote').getCurrentWindow(); w.setBounds(${JSON.stringify(where)}); return JSON.stringify(w.getBounds()) } catch { return null } })()`).catch(() => null)
            if (!bounds) {
                await sleep(250)
            }
        }
        return bounds ? JSON.parse(bounds) : null
    } catch {
        return null
    } finally {
        page?.close()
    }
}

let exitCode = 0
try {
    let ready = false
    for (let i = 0; i < 60; i++) {
        try {
            const targets = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json())
            if (targets.some(t => t.type === 'page' && String(t.url).includes('index.html'))) {
                ready = true
                break
            }
        } catch { /* not up yet */ }
        await sleep(500)
    }
    if (!ready) {
        throw new Error(`The app did not open port ${port} in 30 s. Its log: ${join(profileDir, 'electron.log')}`)
    }
    const place = await moveOffScreen()
    console.log(place ? `the window is off the screen: ${JSON.stringify(place)}` : 'the window could not be taken off the screen: a corner of one pixel of it stays on the display')
    await sleep(1500)

    for (const suite of suites) {
        console.log(`\n=== ${suite} ===`)
        const res = spawnSync(process.execPath, [resolve(suite), String(port), shotDir], { stdio: 'inherit' })
        if (res.status !== 0) {
            exitCode = res.status || 1
        }
    }
} catch (error) {
    console.error(String(error.message || error))
    exitCode = START_FAILED
} finally {
    // asked to end as a browser, then made to, with whatever it started, should it still be there
    try {
        const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) }).then(r => r.json())
        const ws = new WebSocket(version.webSocketDebuggerUrl)
        await new Promise(resolvePromise => {
            ws.addEventListener('open', resolvePromise, { once: true })
            setTimeout(resolvePromise, 1000)
        })
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }))
        await sleep(1200)
        ws.close()
    } catch { /* it is gone already */ }
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
        try { child.kill('SIGKILL') } catch { /* gone */ }
    }
}
process.exit(exitCode)
