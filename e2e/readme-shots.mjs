// The pictures of the README: the features this fork adds, taken from the app as it runs.
//
//   node e2e/readme-shots.mjs                     one instance per language, zh-CN and en-US
//   SHOTS_LANG=zh-CN node e2e/readme-shots.mjs    one language only
//   SHOTS_ONLY=ai-bridge node e2e/readme-shots.mjs    only these pictures, by name and apart by commas, are put under docs/fork/
//   SHOTS_BRIDGE_PORT=18555 node e2e/readme-shots.mjs    the bridge of the instance on that port, not 18423
//
// Each instance is started by e2e/run.mjs off the screen, with a profile of its own and a config that
// has what the pictures show (a PowerShell profile, a serial one on COM1, sample quick commands and
// output triggers, the bridge of the session tools on, on 18423 as it is by default, or on another
// port where that one is taken already, as by the bridge of the user's own Tabby). What is typed is
// typed for real, the commands of the terminal are real commands, and the pictures are what the page
// shows. What a device would print is sample text, let into the serial session as the port would let
// it in, as nothing is wired to the port. The pictures end up under docs/fork/<language>/.
//
// Run by e2e/run.mjs with a port and a folder, it takes the pictures of that one instance:
//   node e2e/readme-shots.mjs <debugPort> <shotDir>
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from './cdp-lib.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const LANGUAGES = ['zh-CN', 'en-US']
const PICTURES = ['overview', 'find', 'log-viewer', 'serial', 'session-tools', 'ai-bridge', 'settings-search', 'scrollback']
const TAB = `(() => {
    const el = [...document.querySelectorAll('session-tools-compose-bar')].find(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.left < window.innerWidth;
    }) || document.querySelector('session-tools-compose-bar');
    return el ? ng.getComponent(el).tab : null;
})()`
const SERIAL_TAB = `ng.getComponent(document.querySelector('serial-tab'))`
/** What a device might print as it boots: short lines, "error" in a few of them */
const BOOT_LOG = [
    '[    0.000000] Booting Linux on physical CPU 0x0000000000 [0x410fd034]',
    '[    0.000000] Linux version 6.6.32 (gcc 13.2.0) #1 SMP PREEMPT',
    '[    0.032144] CPU features: detected: ARM erratum 845369',
    '[    0.120451] mmc0: new DDR50 SDXC card at address 0001',
    '[    0.214748] mmcblk0: p1 p2',
    '[    0.300112] i2c i2c-0: error -110: transfer timed out',
    '[    0.512009] i2c i2c-1: found eeprom 0x50 at 0x50',
    '[    0.688231] net eth0: link down',
    '[    0.901556] random: crng init done',
    '[    1.133770] EXT4-fs (mmcblk0p2): recovery complete',
    '[    1.400018] EXT4-fs (mmcblk0p2): mounted filesystem with ordered data mode',
    '[    1.712345] systemd[1]: systemd 255.4-1 running in system mode',
    '[    1.988900] usb usb1: device descriptor read/64, error -110',
    '[    2.133770] usb usb1: device descriptor read/64, error -71',
    '[    2.400018] FAT-fs (mmcblk0p1): volume was not properly unmounted',
    '[    2.712345] systemd-fsck[210]: /dev/mmcblk0p2: clean, 31240/1146880 files',
    '[    3.001234] sshd[312]: Server listening on 0.0.0.0 port 22.',
    '[    3.400018] systemd[1]: Startup finished in 3.412s (kernel) + 31.207s (userspace)',
    '[    3.612001] login[400]: session opened for user root on console',
    '[    4.100000] error: failed to mount /mnt/data: no such device',
    '[    4.255512] watchdog watchdog0: watchdog did not stop!',
    '',
    'Welcome to the device. Type "help" for the commands.',
]
/** What the device might answer to "version" */
const VERSION_ANSWER = [
    '',
    'U-Boot 2024.01.08 (Jan 29 2024 - 10:12:44 +0800)',
    '',
    'SoC:   Rockchip RK3399',
    'DRAM:  3.9 GiB (effective 4 GiB)',
    'Core:  22 devices, 16 uclasses, devicetree: separate',
    'MMC:   mmc@fe320000: 1, sdhci@fe330000: 0',
    'Loading Environment from MMC... OK',
    '=>',
]

if (process.argv.length > 2) {
    await shoot(Number(process.argv[2]), process.argv[3])
} else {
    const languages = process.env.SHOTS_LANG ? [process.env.SHOTS_LANG] : LANGUAGES
    // all the pictures are taken in the one run of an instance; only those named are put under docs/fork/
    const kept = process.env.SHOTS_ONLY ? process.env.SHOTS_ONLY.split(',').map(name => name.trim()).filter(name => PICTURES.includes(name)) : PICTURES
    let failed = false
    for (const language of languages) {
        const port = 9371 + LANGUAGES.indexOf(language)
        try {
            await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
            console.error(`Port ${port} answers already: another instance is listened to there.`)
            process.exit(2)
        } catch {
            // nothing listens on the port: it is free
        }
        const bridgePort = await portForTheBridge()
        const out = join(tmpdir(), 'tabby-e2e', `readme-shots-${language}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
        rmSync(out, { recursive: true, force: true })
        const res = spawnSync(process.execPath, [join(REPO, 'e2e', 'run.mjs'), String(port), join(out, 'profile'), join(out, 'shots'), fileURLToPath(import.meta.url)], {
            cwd: REPO,
            stdio: 'inherit',
            env: { ...process.env, TABBY_TEST_LANG: language, TABBY_TEST_CONFIG: config(bridgePort) },
        })
        const folder = join(REPO, 'docs', 'fork', language)
        mkdirSync(folder, { recursive: true })
        let taken = 0
        for (const name of kept) {
            const file = join(out, 'shots', `${name}.png`)
            if (existsSync(file)) {
                copyFileSync(file, join(folder, `${name}.png`))
                taken++
            }
        }
        console.log(`${language}: ${taken} of ${kept.length} pictures under docs/fork/${language}/`)
        if (res.status !== 0 || taken !== kept.length) failed = true
    }
    process.exitCode = failed ? 1 : 0
}

/** The bridge is on 18423 by default: SHOTS_BRIDGE_PORT names another, and another is taken where that one is in use already, as by the bridge of the user's own Tabby */
async function portForTheBridge () {
    const named = Number(process.env.SHOTS_BRIDGE_PORT) || 18423
    for (const candidate of named === 18423 ? [18423, 18555] : [named, named + 1]) {
        try {
            await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(1500) })
            console.error(`port ${candidate} answers already: the bridge of the instance goes on the next one`)
        } catch (error) {
            if (error.name === 'TimeoutError') {
                console.error(`port ${candidate} does not answer: taken for in use, and the bridge of the instance goes on the next one`)
                continue
            }
            // nothing listens there: it is free
            return candidate
        }
    }
    console.error('no port found for the bridge of the instance: name one with SHOTS_BRIDGE_PORT')
    process.exit(2)
}

/** What the instances start with: the profiles and the sample rules the pictures show */
function config (bridgePort) {
    // the session logs of the instance: e2e/run.mjs gives them a folder of the profile's, merged under this
    const q = value => JSON.stringify(String(value))
    const quickCommands = [
        ['U-Boot', 'version', 'U-Boot'],
        ['Bootarg', 'printenv bootargs', 'U-Boot'],
        ['Save', 'saveenv', 'U-Boot'],
        ['Dmesg', 'dmesg | tail -n 20', 'Linux'],
        ['IP addr', 'ip -br addr', 'Linux'],
    ]
    return `profiles:
  - type: local
    name: PowerShell
    disableDynamicTitle: true
    options:
      command: ${q('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')}
      args:
        - -NoLogo
      cwd: ${q('C:\\')}
  - type: serial
    name: U-Boot console
    options:
      port: COM1
      baudrate: 115200
      databits: 8
      stopbits: 1
      parity: none
      rtscts: false
      xon: false
      xoff: false
      xany: false
      slowSend: false
sessionTools:
  quickCommands:
${quickCommands.map(([name, command, group]) => `    - name: ${q(name)}
      command: ${q(command)}
      group: ${q(group)}
      addNewLine: true
`).join('')}  triggers:
    enabled: true
    rules:
      - name: Stop the autoboot countdown
        pattern: ${q('Hit any key to stop autoboot')}
        action: send
        response: '\\r'
        cooldownMs: 1000
      - name: A kernel panic
        pattern: ${q('Kernel panic')}
        action: notify
        response: ${q('Kernel panic')}
        cooldownMs: 5000
  aiBridge:
    enabled: true
    port: ${bridgePort}
`
}

/** The pictures of one instance */
async function shoot (port, shotDir) {
    const page = await connect(port)
    const evaluate = expression => page.evaluate(expression)
    const key = async (k, code, vk, modifiers = 0) => {
        const ev = { key: k, code, windowsVirtualKeyCode: vk, modifiers }
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev })
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev })
        await sleep(250)
    }
    const enter = async () => {
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        await page.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' })
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    }
    const typeText = async text => {
        for (const ch of text) {
            await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
            await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
            await sleep(20)
        }
    }
    const clickAt = async (x, y, wait = 300) => {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
        await sleep(wait)
    }
    /** A real click on the middle of what the expression finds */
    const click = async (expr, wait = 300) => {
        const r = JSON.parse(await evaluate(`(() => { const el = ${expr}; if (!el) return 'null'; el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const b = el.getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }) })()`))
        if (!r || !r.w || !r.h) throw new Error(`not on the page: ${expr.slice(0, 120)}`)
        await clickAt(r.x, r.y, wait)
        return r
    }
    const toolbar = `[...document.querySelectorAll('app-root button.btn-tab-bar')]`
    const tooltip = b => `(${b}.getAttribute('ng-reflect-ngb-tooltip') || ${b}.title || '')`
    const shot = name => page.shot(join(shotDir, `${name}.png`))
    /** The window 1280 wide and as high as asked, off the screen still */
    const height = async px => {
        await evaluate(`(() => { require('@electron/remote').getCurrentWindow().setBounds({ x: -4000, y: 100, width: 1280, height: ${px} }); return true })()`)
        await sleep(700)
    }
    /** Opens a profile from the picker of the toolbar, as a user does, and waits for its tab */
    const openProfile = async (name, tabSelector) => {
        await click(`${toolbar}[1]`)
        await page.until(`!!document.querySelector('selector-modal')`, 20, 150)
        await sleep(400)
        const titles = await evaluate(`[...document.querySelectorAll('selector-modal .list-group-item')].map(e => (e.querySelector('.title')?.textContent ?? e.textContent).trim())`)
        const index = titles.findIndex(t => t === name)
        if (index < 0) throw new Error(`"${name}" is not in the picker: ${titles.join(' | ')}`)
        await click(`document.querySelectorAll('selector-modal .list-group-item')[${index}]`, 800)
        await page.until(`!!document.querySelector(${JSON.stringify(tabSelector)})`, 60, 300)
        await sleep(1500)
    }
    /** Typed in the terminal, as it is, and Enter */
    const type = async (selector, command) => {
        await click(selector, 200)
        await typeText(command)
        await enter()
        await sleep(1300)
    }
    const findDialog = async (scope, text) => {
        await page.until(`!!document.querySelector('${scope} terminal-find-dialog input[type="text"]')`, 30, 150)
        await sleep(500)
        await typeText(text)
        await sleep(900)
    }

    await page.until(`(() => { const el = document.querySelector('app-root'); return !!(el && ng.getComponent(el)?.ready) })()`, 80, 300)
    await sleep(1000)
    await height(640)

    // ------------------------------------------------------------ the window as it is used: a terminal, the quick commands docked on the right
    await openProfile('PowerShell', 'session-tools-compose-bar')
    // the tab the app opened by itself is closed: only what the pictures are of stays (the one just opened is the active one)
    await evaluate(`(async () => { const root = ng.getComponent(document.querySelector('app-root')); for (const t of root.app.tabs.filter(t => t !== root.app.activeTab)) await root.app.closeTab(t, true); return root.app.tabs.length })()`)
    await sleep(800)
    const screen = `document.querySelector('session-tools-compose-bar')?.closest('split-tab-component, app-root')?.querySelector('.xterm-screen') || [...document.querySelectorAll('.xterm-screen')].find(e => e.getBoundingClientRect().width > 0)`
    for (const command of ['python --version', 'git --version', 'node --version', 'Get-ChildItem C:\\Windows\\System32\\drivers\\etc -Name']) {
        await type(screen, command)
    }
    await click(`${toolbar}.find(b => /快捷命令|Quick commands/i.test(${tooltip('b')}))`, 500)
    await page.until(`!!document.querySelector('session-tools-quick-commands-panel:not(.d-none)')`, 20, 150)
    await sleep(400)
    await click(`document.querySelector('session-tools-quick-commands-panel .qcp-win-controls .fa-columns').closest('button')`, 600)
    // a command half typed in the compose bar, as it is used
    await click(`document.querySelector('session-tools-compose-bar textarea')`, 200)
    await typeText('ping 192.168.1.100 -t')
    await sleep(600)
    await shot('overview')
    await key('A', 'KeyA', 65, 2)
    await key('Delete', 'Delete', 46)
    await sleep(200)
    // the panel closed again, by the button that opened it
    await click(`${toolbar}.find(b => /快捷命令|Quick commands/i.test(${tooltip('b')}))`, 600)

    // ------------------------------------------------------------ a serial port with a device booting: the find dialog over its log
    await height(800)
    await openProfile('U-Boot console', 'serial-tab')
    await page.until(`!!(${SERIAL_TAB}.session?.open)`, 60, 300)
    await sleep(800)
    const emit = async (tab, lines) => evaluate(`(() => { ${tab}.session.emitOutput(Buffer.from(${JSON.stringify(lines.join('\r\n') + '\r\n')}, 'utf8')); return true })()`)
    const serialScreen = `document.querySelector('serial-tab .xterm-screen')`
    await emit(SERIAL_TAB, BOOT_LOG)
    await sleep(700)
    await click(serialScreen, 200)
    await key('F', 'KeyF', 70, 2 + 8)
    await findDialog('serial-tab', 'error')
    await shot('find')
    await key('Escape', 'Escape', 27)
    await sleep(400)

    // ------------------------------------------------------------ the log of the serial session, with its timestamps, searched in its viewer
    const tools = `ng.getComponent(document.querySelector('session-tools-compose-bar')).tools`
    await click(`[...document.querySelectorAll('serial-tab terminal-toolbar button')].find(b => /ECHO/i.test(b.textContent))`, 500)
    await evaluate(`(() => { ${tools}.startLogging(${SERIAL_TAB}); return true })()`)
    await sleep(500)
    await type(serialScreen, 'version')
    await emit(SERIAL_TAB, VERSION_ANSWER)
    await sleep(1200)
    await evaluate(`(() => { ${tools}.viewLog(${SERIAL_TAB}); return true })()`)
    await page.until(`(() => { const el = document.querySelector('session-tools-log-viewer'); try { const v = el && ng.getComponent(el); return !!(v && v.frontend && v.frontend.xterm && v.frontend.xterm.buffer.active.length > 8) } catch { return false } })()`, 40, 250)
    await sleep(1200)
    await click(`document.querySelector('session-tools-log-viewer .log-viewer-toolbar button:has(.fa-search)')`, 600)
    await findDialog('session-tools-log-viewer', 'mmc')
    await shot('log-viewer')
    await key('Escape', 'Escape', 27)
    await sleep(300)

    // ------------------------------------------------------------ the serial port's toolbar, and the menu of sending a file
    await click(`[...document.querySelectorAll('tab-header')].find(t => /COM1/.test(t.textContent))`, 900)
    // the matches of the search before are no longer lit
    await evaluate(`(() => { ${SERIAL_TAB}.frontend.cancelSearch(); return true })()`)
    await sleep(400)
    await click(`document.querySelector('serial-tab terminal-toolbar [ngbDropdownToggle]')`, 700)
    await shot('serial')
    await key('Escape', 'Escape', 27)

    // ------------------------------------------------------------ the settings: the search, the session tools, the bridge
    await height(900)
    await click(`${toolbar}.at(-1)`, 800)
    await page.until(`!!document.querySelector('settings-tab .settings-search-box input')`, 30, 150)
    await sleep(900)
    await click(`document.querySelector('settings-tab .settings-search-box input')`, 200)
    await typeText(process.env.TABBY_TEST_LANG?.startsWith('zh') ? '日志' : 'log')
    await sleep(1200)
    await shot('settings-search')
    await key('Escape', 'Escape', 27)
    await sleep(300)
    await click(`[...document.querySelectorAll('settings-tab .nav-link, settings-tab a, settings-tab button')].find(e => /^(会话工具|Session tools)$/.test((e.textContent || '').trim()))`, 900)
    console.log('        the sections of the page:', JSON.stringify(await evaluate(`[...document.querySelectorAll('settings-tab h3')].map(h => (h.textContent || '').trim())`)))
    /** Puts a section of the page at the top of the view */
    const goTo = async pattern => {
        await evaluate(`(() => { const h = [...document.querySelectorAll('settings-tab h3')].find(e => ${pattern}.test((e.textContent || '').trim())); if (!h) throw new Error('no such section'); h.scrollIntoView({ block: 'start' }); return true })()`)
        await sleep(700)
    }
    await goTo('/^(快捷命令|Quick commands)$/')
    await shot('session-tools')
    await goTo('/AI/')
    await shot('ai-bridge')

    // ------------------------------------------------------------ scrolled back to read while rows keep coming in
    await height(800)
    await click(`[...document.querySelectorAll('tab-header')].find(t => /PowerShell/.test(t.textContent))`, 900)
    // more in the terminal than one screen holds, so that there is something to scroll back to
    await type(screen, 'node --help')
    await evaluate(`(() => { ${TAB}.frontend.xterm.scrollToTop(); return true })()`)
    await sleep(600)
    await emit(TAB, Array.from({ length: 24 }, (_, i) => `[demo] output line ${i + 1}, printed while the view was scrolled back`))
    await page.until(`(() => { const n = document.querySelector('.new-output-notice'); return !!(n && n.offsetParent) })()`, 30, 200)
    console.log('        the notice says:', await evaluate(`(document.querySelector('.new-output-notice')?.textContent || '').trim()`))
    await sleep(900)
    await shot('scrollback')

    page.close()
}
