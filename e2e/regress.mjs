// Runs the end-to-end suites against the app as built in this checkout, each in an instance of its
// own that e2e/run.mjs starts off the screen, and sums up.
//
//   node e2e/regress.mjs               every suite
//   node e2e/regress.mjs serial find   those whose names begin so
//   node e2e/regress.mjs --list        the names, with what each suite checks
//
// Each instance is given the config its suite needs. The profiles, the pictures and the logs of a run
// are kept together in a folder under the system's temporary one, told at the end.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { systemLanguage } from './systemLanguage.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const START_FAILED = 3

const yaml = text => text.replace(/^\n/, '').replace(/^        /gm, '')
/** A path as a config file takes it between quotes: with forward slashes, whatever the system writes */
const quotedPath = file => `"${file.replace(/\\/g, '/')}"`
/** A file as last written so many days ago */
const fileDaysOld = (file, days, text = 'a line of log\n') => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const then = new Date(Date.now() - days * 86_400_000)
    utimesSync(file, then, then)
}

/** The file last written under a folder, or null when there is none such */
const newestFile = folder => {
    let newest = null
    const walk = dir => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const file = join(dir, entry.name)
            if (entry.isDirectory()) {
                walk(file)
            } else if (entry.isFile()) {
                const mtime = statSync(file).mtimeMs
                if (!newest || mtime > newest.mtimeMs) {
                    newest = { file, mtimeMs: mtime }
                }
            }
        }
    }
    try {
        walk(folder)
    } catch { /* nothing of it there: the plugin has no such folder */ }
    return newest
}
const writtenAt = mtimeMs => {
    const d = new Date(mtimeMs)
    const two = n => String(n).padStart(2, '0')
    return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}
/**
 * The plugins whose bundle was built before the newest of their sources. What the suites then try is
 * not what is in the sources, whatever the runs say of it. A file written again with nothing changed
 * in it is taken so too: built once more, the bundle is as it was, and all is well.
 */
const builtBeforeTheirSources = () => readdirSync(REPO, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('tabby-'))
    .flatMap(plugin => {
        const bundle = join(REPO, plugin.name, 'dist', 'index.js')
        if (!existsSync(bundle)) {
            return []
        }
        const built = statSync(bundle).mtimeMs
        const newest = ['src', 'locale']
            .map(part => newestFile(join(REPO, plugin.name, part)))
            .filter(Boolean)
            .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
        return newest && newest.mtimeMs > built
            ? [{ plugin: plugin.name, built, source: relative(REPO, newest.file), written: newest.mtimeMs }]
            : []
    })

// The bridge of the session tools is asked over HTTP on these ports, each written into the config of
// the instance that uses it. TABBY_TEST_*_PORT moves one, should another program have it.
const BRIDGE_PORT = {
    bridge: Number(process.env.TABBY_TEST_MCP_PORT || 18442),
    coldBoot: Number(process.env.TABBY_TEST_COLD_PORT || 18431),
    audit: Number(process.env.TABBY_TEST_AUDIT_PORT || 18429),
}
// The telnet server of the `tab-recovery` suite listens on this port, started by the suite itself
const TELNET_PORT = { echo: Number(process.env.TABBY_TEST_TELNET_PORT || 18599) }
// The port the `serial-share` suite shares a COM port on, between its two instances, on 127.0.0.1
const SHARE_PORT = Number(process.env.TABBY_TEST_SHARE_PORT || 18597)
// The port the `password-eye` suite listens on itself and says nothing from, on 127.0.0.1: the SSH
// profile of its instance connects there, and waits
const SSH_SILENT_PORT = Number(process.env.TABBY_TEST_SSH_SILENT_PORT || 18596)
const bridgeOn = port => yaml(`
        sessionTools:
          aiBridge:
            enabled: true
            port: ${port}
            requireAuth: false
            defaultAccess: write
            approvalMode: never
    `)
const quickCommands = names => yaml(`
        sessionTools:
          quickCommands:
${names.map(name => `            - name: ${name}
              command: echo ${name.toUpperCase()}
              addNewLine: true
`).join('')}`)

const SUITES = [
    {
        name: 'log-viewer',
        file: 'log-viewer-triggers-bridge.e2e.mjs',
        what: 'the search of the log viewer, a trigger that fires once across a config save, the bridge over HTTP',
        // the suite edits the rule's pattern to NEWMARK later on: the rule must start on BOOTMARK
        config: yaml(`
        sessionTools:
          triggers:
            enabled: true
            rules:
              - name: OnceRule
                pattern: BOOTMARK
                action: notify
                response: ONCE-FIRED
                cooldownMs: 0
                once: true
          aiBridge:
            enabled: true
            port: ${BRIDGE_PORT.bridge}
            requireAuth: false
            defaultAccess: write
            approvalMode: never
          log:
            autoStartTypes:
              - ssh
              - serial
              - telnet
    `),
        env: { TABBY_TEST_MCP_PORT: String(BRIDGE_PORT.bridge) },
    },
    { name: 'status-bar-timer', file: 'status-bar-timer.e2e.mjs', what: 'the status bar reads its entries only while shown, by one timer' },
    {
        name: 'clear-terminal',
        file: 'clear-terminal.e2e.mjs',
        what: 'clearing the terminal from its menu, with a right click made for real: a shell that clears its own screen is asked to, a serial port has its buffer cleared and is told nothing; and with its hotkey, pressed for real',
        // the menu on a right click, as Windows has it off by default; and a key for the clearing, which has none on Windows
        config: yaml(`
        terminal:
          rightClick: menu
        hotkeys:
          clear:
            - Ctrl-Shift-K
    `),
    },
    {
        name: 'menu-at-once',
        file: 'menu-at-once.e2e.mjs',
        what: 'the menu of a tab and the menu of the terminal are asked for at once on a right click made for real: the serial ports are among the profiles as last found, looked for again meanwhile, and a port that came is among them within a look',
        // the menu on a right click in the terminal, as Windows has it off by default
        config: yaml(`
        terminal:
          rightClick: menu
    `),
    },
    {
        name: 'menu-elsewhere',
        file: 'menu-elsewhere.e2e.mjs',
        what: 'a right click on another tab, or from the terminal\'s menu onto a tab, while a menu is open opens the menu there of the one click: the release of the click that closed the menu is made the right click it was',
        // the menu on a right click in the terminal, as Windows has it off by default
        config: yaml(`
        terminal:
          rightClick: menu
    `),
    },
    { name: 'serial', file: 'serial.e2e.mjs', what: 'the serial plugin on a real COM port: a custom baud rate, local echo, the title, waiting for a device' },
    { name: 'find-typing', file: 'find-while-typing.e2e.mjs', what: 'the find dialog as the text is typed, F3, a match across a wrapped line, whole word' },
    { name: 'quick-commands', file: 'quick-commands-manage.e2e.mjs', what: 'quick commands run, edited, moved and deleted from their menu, in the panel and on the bar', config: quickCommands(['alpha', 'bravo', 'charlie']) },
    {
        name: 'quick-commands-panel',
        file: 'quick-commands-panel.e2e.mjs',
        what: 'the panel of the quick commands: floating and docked, dragged, resized, recording, collapsed',
        config: yaml(`
        sessionTools:
          quickCommands:
            - name: wlan0-status
              command: wifi wpa_cli -i wlan0 -x 9877 status
              group: WiFi
              addNewLine: true
            - name: echo-hello
              command: echo HELLO_FROM_PANEL
              group: Test
              addNewLine: true
            - name: float-macro
              command: |-
                echo FLOAT_REC_1
                echo FLOAT_REC_2
              addNewLine: true
              lineByLine: true
              lineDelayMs: 200
    `),
    },
    { name: 'quick-commands-delete', file: 'quick-commands-delete-many.e2e.mjs', what: 'quick commands deleted, one from its row or several picked out together', config: quickCommands(['alpha', 'bravo', 'charlie', 'delta']) },
    { name: 'quick-command-bar', file: 'quick-command-bar-recording.e2e.mjs', what: 'the record and stop buttons of the quick command bar, and the pauses typed between the commands kept for the replay' },
    { name: 'find-dialog', file: 'find-dialog.e2e.mjs', what: 'the find dialog of the terminal: dragged, next under output, focus, where it reopens' },
    { name: 'find-view', file: 'find-from-view.e2e.mjs', what: 'a search starts from what is in view' },
    { name: 'find-history', file: 'find-history.e2e.mjs', what: 'the list of the recent searches of the find dialog' },
    {
        name: 'find-stream',
        file: 'find-stream.e2e.mjs',
        what: 'a search on a stream with no line end, found more times than are kept, while output keeps coming in: the page keeps answering, the keys are acted on',
        // a scrollback of seven thousand rows: the stream fills it soon, there is more of it than matches are kept, and rows are let go of at the top while the search is on
        config: yaml(`
        terminal:
          scrollbackLines: 7000
    `),
    },
    { name: 'scrollback', file: 'scrollback.e2e.mjs', what: 'scrolling back to read while the terminal keeps printing: the view stays, by wheel, scrollbar, key or selection, and through a resize; it follows again at the bottom or on input; rows printed below the view are counted and said by a notice that goes back down when clicked' },
    {
        name: 'tab-recovery',
        file: 'tab-recovery.e2e.mjs',
        what: 'the history of a tab is there still once the app is closed and started again: the tab connects again on its own, the history stays through the clearing that a connection starts with, and what the new connection prints comes after it; also while the host is away at first, and through the retries that bring it back',
        // the app is started twice in the one profile, and the tab goes to a telnet server of the suite's own, which stands in for an SSH host, there being no SSH server to test against; the clearing is on, as SSH profiles have it by default. The tab reconnects by itself, a second apart, which is what brings it back in the run of a host away at first; the reconnecting is not told on the desktop, where a toast would show on the user's
        config: yaml(`
        terminal:
          desktopNotifications: false
        sessionTools:
          autoReconnect:
            enabled: true
            initialDelay: 1
            multiplier: 1
            maxDelay: 1
            maxAttempts: 0
        profiles:
          - id: echo
            type: telnet
            name: ECHO
            group: ''
            clearServiceMessagesOnConnect: true
            extensions:
              session-tools:
                autoReconnect: on
            options:
              host: 127.0.0.1
              port: ${TELNET_PORT.echo}
        `),
        // once with the server there as the app starts again, and once without it: the connection is refused then, and made by the retries of the tab once the server is back
        runs: [
            { label: 'host there at once' },
            { label: 'host away at first', env: { TABBY_TEST_HOST_AWAY_FIRST: '1' } },
        ],
        env: { TABBY_TEST_LAUNCHES: '2', TABBY_TEST_TELNET_PORT: String(TELNET_PORT.echo) },
    },
    { name: 'selector', file: 'selector.e2e.mjs', what: 'the selector popups, as they were' },
    { name: 'status-bar-entries', file: 'status-bar-entries.e2e.mjs', what: 'every entry of the status bar still works, and quickly' },
    { name: 'status-bar-click', file: 'status-bar-swallowed-click.e2e.mjs', what: 'a click on the status bar is not swallowed while its entries are redrawn' },
    { name: 'serial-names', file: 'serial-port-names.e2e.mjs', what: 'a serial tab is named after its port, and a port in use says so' },
    { name: 'serial-send-file', file: 'serial-send-file.e2e.mjs', what: 'a file sent over the serial port with XMODEM and YMODEM from the toolbar, on a real COM port: waiting for the device to ask, keys typed meanwhile, how the file goes, how it ended, and the device having it whole' },
    {
        name: 'serial-hotplug',
        file: 'serial-hotplug.e2e.mjs',
        what: 'the lists of the serial ports follow the devices while each is open, a port of a moment standing in for one plugged in: the page of the profiles, the Device field of an editor, the profile picker and the list of the ports; what is typed stays, and the row selected stays on its entry',
        // a profile that has no port asks for one each time, which is what opens the list of the ports
        config: yaml(`
        profiles:
          - id: asks-for-its-port
            type: serial
            name: ASKPORT
            group: ''
            options:
              port: ''
              baudrate: null
        `),
    },
    { name: 'session-tools', file: 'session-tools-basics.e2e.mjs', what: 'the status bar entry, the placeholder dialog, the quick command bar, an output trigger' },
    {
        name: 'tab-memory',
        file: 'tab-memory.e2e.mjs',
        what: 'tabs opened, filled and closed leave nothing behind, with logging, highlighting, the bridge and suggestions on as a user has them: the session tools hold a state for the tabs that are open only, and the page keeps little of a tab closed, in memory and in nodes',
        // the session tools as a user of serial ports has them: logging started by itself, rules of highlighting, the bridge on
        config: yaml(`
        profiles:
          - id: memory-pick
            type: serial
            name: MEMORY-PICK
            group: ''
            options:
              port: ''
              baudrate: 115200
        sessionTools:
          log:
            autoStartTypes:
              - ssh
              - serial
              - telnet
          highlight:
            rules:
              - enabled: true
                pattern: 'error|failed|failure|critical|fatal|denied|panic'
                isRegex: true
                caseSensitive: false
                foreground: '#ff5252'
                bold: true
              - enabled: true
                pattern: 'success|succeeded|ok|passed|connected'
                isRegex: true
                caseSensitive: false
                foreground: '#00e676'
          aiBridge:
            enabled: true
            port: ${BRIDGE_PORT.bridge}
            requireAuth: false
            defaultAccess: write
            approvalMode: never
    `),
        env: { TABBY_TEST_MCP_PORT: String(BRIDGE_PORT.bridge) },
    },
    {
        name: 'serial-network',
        file: 'serial-network.e2e.mjs',
        what: 'a serial port on another machine, as RFC 2217 says, against a server of the suite\'s own on 127.0.0.1: a profile made for it in the editor, the template for such ports opened by a click on the page of the profiles, the profile opened from that page, typed to for real, a rate the server refuses and one it takes, lines set from here, the server letting the client go and a key connecting again, the quick connect, a server not there and a key trying it again',
    },
    {
        name: 'serial-share',
        file: 'serial-share.e2e.mjs',
        what: 'a real COM port shared over the network, as RFC 2217 says, to a second instance of the app that the suite starts itself, on 127.0.0.1: the terminal with the focus back once it is shared, typed to for real through both processes to the port, a rate and a line changed from there and really set on the port, a second client turned away, the tab closed; and shared from its profile, with a word, stopped with the focus back',
        // three profiles of a port: one shares nothing until asked from the toolbar, at the port named here; one shares with a word as soon as its port is open; one names no address to listen at, which shares nothing and says so
        config: yaml(`
        profiles:
          - id: share-by-click
            type: serial
            name: SHARE-BUTTON
            group: ''
            options:
              port: ''
              baudrate: 115200
              share:
                enabled: false
                host: 127.0.0.1
                port: ${SHARE_PORT}
                word: ''
          - id: share-by-profile
            type: serial
            name: SHARE-WORD
            group: ''
            options:
              port: COM1
              baudrate: 115200
              share:
                enabled: true
                host: 127.0.0.1
                port: ${SHARE_PORT}
                word: sesame
          - id: share-nowhere
            type: serial
            name: SHARE-NOWHERE
            group: ''
            options:
              port: COM1
              baudrate: 115200
              share:
                enabled: true
                host: ' '
                word: ''
        `),
        // once shared from the toolbar, and once from the profile with a word
        runs: [{ label: 'from the toolbar' }, { label: 'from the profile, with a word', env: { TABBY_TEST_SHARE_RUN: '2' } }],
        env: { TABBY_TEST_SHARE_PORT: String(SHARE_PORT) },
    },
    { name: 'bridge', file: 'bridge-server.e2e.mjs', what: 'the MCP server of the bridge: over HTTP, over stdio, access and approval' },
    { name: 'bridge-cold-boot', file: 'bridge-cold-boot.e2e.mjs', what: 'the MCP server of the bridge is up from a cold start, before any terminal is', config: bridgeOn(BRIDGE_PORT.coldBoot), env: { TABBY_TEST_COLD_PORT: String(BRIDGE_PORT.coldBoot) } },
    { name: 'bridge-serial', file: 'bridge-serial.e2e.mjs', what: 'the tools of the bridge for a serial session, on a real COM port: DTR and RTS set, Break held, each asked about and audited', config: bridgeOn(BRIDGE_PORT.bridge), env: { TABBY_TEST_MCP_PORT: String(BRIDGE_PORT.bridge) } },
    { name: 'settings-focus', file: 'settings-focus-audit.e2e.mjs', what: 'the page of the session tools in the settings, control by control, the focus never dropping', env: { TABBY_TEST_AUDIT_PORT: String(BRIDGE_PORT.audit) } },
    {
        name: 'pattern-hints',
        file: 'pattern-hints.e2e.mjs',
        what: 'a pattern that will not work is said so under its rule in the settings, as typed for real: an expression that does not parse, one written with slashes and flags',
        config: yaml(`
        profiles:
          - type: serial
            name: E2E-Serial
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
          highlight:
            enabled: true
            rules:
              - { enabled: true, pattern: '(', isRegex: true, foreground: '#ff5252', bold: true }
              - { enabled: true, pattern: '/error/i', isRegex: true, foreground: '#ff5252', bold: true }
              - { enabled: true, pattern: 'ERROR|WARN', isRegex: true, foreground: '#ff5252', bold: true }
              - { enabled: true, pattern: '(', isRegex: false, foreground: '#ff5252', bold: true }
          triggers:
            enabled: true
            rules:
              - { name: broken, pattern: '[a-', isRegex: true, action: notify, response: said, cooldownMs: 0 }
              - { name: fine, pattern: 'login:', isRegex: false, action: notify, response: said, cooldownMs: 0 }
    `),
    },
    { name: 'settings-search', file: 'settings-search.e2e.mjs', what: 'the search of the settings: read out of sight, typed into, gone from to a row; what each kind of connection has set in it, on no page, found and gone to the page of the profiles' },
    {
        name: 'insert-variables',
        file: 'insert-variables.e2e.mjs',
        what: 'the variables of a log file name and the tokens of a timestamp format, offered under their inputs and put where the caret is',
        config: yaml(`
        sessionTools:
          log:
            enabled: true
    `),
    },
    {
        name: 'password-eye',
        file: 'password-eye.e2e.mjs',
        what: 'the eye that shows a password as it was typed, with the caret left in the field to type on: in the dialog that asks for one, in the word of a serial port on another machine, and in the panel of the keyboard-interactive authentication of SSH, shown for a question the suite puts on the tab while it connects to a server that says nothing, the suite\'s own',
        // an SSH profile that connects to the server of the suite, which answers nothing: the session waits
        config: yaml(`
        profiles:
          - id: eye-ssh
            type: ssh
            name: EYE-SSH
            group: ''
            options:
              host: 127.0.0.1
              port: ${SSH_SILENT_PORT}
              user: tester
              auth: password
              readyTimeout: 120000
    `),
        env: { TABBY_TEST_SSH_SILENT_PORT: String(SSH_SILENT_PORT) },
    },
    {
        name: 'log-retention',
        file: 'log-retention.e2e.mjs',
        what: 'the logs older than the retention setting keeps are removed, at the start and from the settings; files that are no logs, and those a logger is writing, stay',
        // the logs of this instance go to a directory of its own, laid out before it starts
        config: ({ out }) => yaml(`
        sessionTools:
          log:
            enabled: true
            directory: ${quotedPath(join(out, 'log-fixtures'))}
            retentionDays: 30
    `),
        // as the directory is before the app starts: a log older than the setting keeps, one written today, a file that is no log, and one under a subdirectory
        beforeStart: ({ out }) => {
            const directory = join(out, 'log-fixtures')
            fileDaysOld(join(directory, 'at-start-old.log'), 40)
            fileDaysOld(join(directory, 'at-start-new.log'), 0)
            fileDaysOld(join(directory, 'at-start-old.txt'), 400)
            fileDaysOld(join(directory, 'sub', 'at-start-old.log'), 40)
        },
    },
    {
        name: 'profiles',
        file: 'profiles.e2e.mjs',
        what: 'one click on a profile opens its editor, two open its connection, and a click on a template the editor of a new profile made from it',
        config: yaml(`
        profiles:
          - type: local
            name: E2E-Local
    `),
    },
    {
        name: 'language',
        file: 'language.e2e.mjs',
        what: 'the language of the interface: the system\'s own when none is chosen, the one chosen otherwise',
        // once with no language in the config, for the system's own, and once with one chosen
        runs: [
            { label: 'as the system says', lang: null, expect: systemLanguage() },
            { label: 'as chosen', lang: 'en-US', expect: 'en-US' },
        ],
        env: expected => ({ TABBY_EXPECT_LANG: expected }),
    },
    {
        name: 'translations',
        file: 'translations.e2e.mjs',
        what: 'the Chinese catalogs: they load, and every row of the settings is said in Chinese',
        runs: [{ label: 'zh-CN', lang: 'zh-CN' }, { label: 'zh-TW', lang: 'zh-TW' }],
    },
]

const args = process.argv.slice(2)
if (args.includes('--list') || args.includes('--help')) {
    console.log('The end-to-end suites, each in an instance of its own (npm run e2e -- <name>...):')
    for (const suite of SUITES) {
        console.log(`  ${suite.name.padEnd(24)} ${suite.what}${suite.runs ? `  [${suite.runs.map(run => run.label).join('; ')}]` : ''}`)
    }
    process.exit(0)
}
const wanted = args.filter(arg => !arg.startsWith('-'))
const unknown = wanted.filter(name => !SUITES.some(suite => suite.name.startsWith(name)))
if (unknown.length) {
    console.error(`No suite is called: ${unknown.join(', ')}. node e2e/regress.mjs --list names them.`)
    process.exit(2)
}
const chosen = SUITES.filter(suite => !wanted.length || wanted.some(name => suite.name.startsWith(name)))

const stale = builtBeforeTheirSources()
for (const { plugin, built, source, written } of stale) {
    console.log(`${plugin}: built ${writtenAt(built)}, before ${source} was written (${writtenAt(written)}): what is in the sources is not what is tried`)
}

const defaultLang = process.env.TABBY_TEST_LANG || 'zh-CN'
const basePort = Number(process.env.TABBY_TEST_CDP_PORT || 9333)
const out = join(tmpdir(), 'tabby-e2e', new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(join(out, 'logs'), { recursive: true })

// every run under a name of its own; TABBY_TEST_SERIAL_SKIP and TABBY_TEST_SERIAL_BUSY go through as they are
const runs = chosen.flatMap(suite => (suite.runs ?? [{}]).map((run, i) => ({ suite, run, key: `${suite.name}${suite.runs ? `-${i + 1}` : ''}` })))
const started = Date.now()
const rows = []
runs.forEach(({ suite, run, key }, i) => {
    const expected = run.expect ?? null
    if (suite.name === 'language' && !expected) {
        const why = 'the language of this system is not one the app has, and which one it takes then is not told here'
        console.log(`${key.padEnd(26)} SKIP  ${why}`)
        rows.push({ key, label: suite.name, skipped: why })
        return
    }
    const place = { out, key }
    const env = {
        ...process.env,
        // an empty TABBY_TEST_LANG leaves no language in the config: the app takes the system's own
        TABBY_TEST_LANG: run.lang === null ? '' : (run.lang ?? defaultLang),
        TABBY_TEST_CONFIG: typeof suite.config === 'function' ? suite.config(place) : (suite.config || ''),
        ...(typeof suite.env === 'function' ? suite.env(expected) : suite.env),
        ...(typeof run.env === 'function' ? run.env(expected) : run.env),
    }
    // what must stand before the instance starts
    if (typeof suite.beforeStart === 'function') {
        suite.beforeStart(place)
    }
    const command = [join(REPO, 'e2e', 'run.mjs'), String(basePort + i), join(out, 'profiles', key), join(out, 'shots', key), join(REPO, 'e2e', 'suites', suite.file)]
    const t0 = Date.now()
    let res
    for (let attempt = 1; attempt <= 2; attempt++) {
        res = spawnSync(process.execPath, command, { cwd: REPO, env, encoding: 'utf8', timeout: 20 * 60 * 1000, maxBuffer: 256 * 1024 * 1024 })
        // an instance that did not come up says nothing of the app: it is started once more
        if (res.status !== START_FAILED) {
            break
        }
        console.log(`${key.padEnd(26)} the instance did not come up${attempt === 1 ? ', starting it again' : ''}`)
    }
    const output = (res.stdout || '') + (res.stderr || '') + (res.error ? `\n(runner: ${res.error.message})\n` : '')
    writeFileSync(join(out, 'logs', `${key}.log`), output, 'utf8')
    const lines = output.split(/\r?\n/)
    const pass = lines.filter(line => /^PASS\s/.test(line)).length
    // what the page threw during the run counts as failed checks too: e2e/cdp-lib.mjs says them as the suite ends
    const fail = lines.filter(line => /^(FAIL|PAGE-ERROR)\s/.test(line)).length
    const skipped = lines.find(line => /^SKIP\s/.test(line))?.replace(/^SKIP\s+/, '').trim() ?? ''
    const code = res.status === null ? `signal ${res.signal}` : String(res.status)
    const secs = Math.round((Date.now() - t0) / 1000)
    rows.push({ key, label: `${suite.name}${run.label ? ` (${run.label})` : ''}`, pass, fail, skipped, code, secs })
    console.log(`${key.padEnd(26)} ${skipped ? 'SKIP' : fail || res.status !== 0 ? 'FAIL' : 'ok'}   PASS ${String(pass).padStart(3)}  FAIL ${String(fail).padStart(3)}  ${String(secs).padStart(3)}s  ${suite.file}${skipped ? `  (${skipped})` : ''}`)
})

const green = rows.filter(row => !row.skipped && !row.fail && row.code === '0').length
const skipped = rows.filter(row => row.skipped)
const bad = rows.filter(row => !row.skipped && (row.fail || row.code !== '0'))
console.log(`\n${green} of ${rows.length} runs green, ${skipped.length} skipped, ${rows.reduce((sum, row) => sum + (row.pass || 0), 0)} checks passed, ${rows.reduce((sum, row) => sum + (row.fail || 0), 0)} failed, in ${Math.round((Date.now() - started) / 1000)} s`)
for (const row of skipped) {
    console.log(`  skipped, ${row.label}: ${row.skipped}`)
}
console.log(`profiles, pictures and logs: ${out}`)
for (const { plugin, built, source, written } of stale) {
    console.log(`\n--- ${plugin}: built before its newest source ---`)
    console.log(`  its bundle is from ${writtenAt(built)}, and ${source} was written at ${writtenAt(written)}: build the plugin again (npm run build), and what is tried is what is in the sources`)
}
for (const row of bad) {
    console.log(`\n--- ${row.label} (exit ${row.code}) ---`)
    for (const line of readFileSync(join(out, 'logs', `${row.key}.log`), 'utf8').split(/\r?\n/).filter(line => /^(FAIL|PAGE-ERROR)\s/.test(line) || /Error|runner:/.test(line)).slice(0, 30)) {
        console.log(line.slice(0, 400))
    }
}
process.exitCode = bad.length || stale.length ? 1 : 0
