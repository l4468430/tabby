import { Injectable, NgZone } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, ConfigService, LogService, Logger, NotificationsService, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { getSessionToolsConfig, type AiAccessLevel, type AiBridgeConfig } from '../api'
import { SessionToolsMiddleware } from '../middleware/sessionToolsMiddleware'
import { AiApproveModalComponent } from './aiApproveModal.component'
import { assessCommandRisk, type CommandRisk } from './commandRisk'
import { CommandRunnerHost, startRunCommand, startWaitFor } from './commandRunner'
import { resolveKeySequence, SUPPORTED_KEY_NAMES } from './keyMap'
import { generateMcpToken, McpHttpServer } from './mcpHttpServer'
import { McpRouter } from './mcpProtocol'
import { OutputRingBuffer } from './outputRingBuffer'
import { screenRows } from './screenRows'

const MAX_AUDIT_ENTRIES = 200

/** What is at stake when the modem lines of a serial port are set, or Break is sent on it: asked about in every mode but the one that never asks */
const SERIAL_LINES_RISK: CommandRisk = { level: 'high', reason: _('Changing the modem lines of a serial port: a low DTR resets many devices') }
const SERIAL_BREAK_RISK: CommandRisk = { level: 'high', reason: _('A Break signal: many devices take it as a reset or an interrupt') }

/** How long Break may be held for the bridge */
const MAX_BREAK_MS = 5000

/**
 * What the bridge needs of a serial session, as `tabby-serial` has its class: a tab whose session
 * has these is spoken of as a serial one.
 */
interface SerialLineSession {
    readonly dtr: boolean
    readonly rts: boolean
    setLines: (lines: { dtr?: boolean, rts?: boolean }) => Promise<void>
    holdBreak: (durationMs: number) => Promise<void>
}

export interface AiAuditEntry {
    at: number
    session: string
    tool: string
    summary: string
    outcome: string
}

export interface AiTabCallbacks {
    sendWithoutRecording: (payload: string) => void
    isFocused: () => boolean
}

interface AiTabEntry {
    tabId: string
    tab: BaseTerminalTabComponent<any>
    /** Per-tab override; null means follow `cfg.defaultAccess` */
    accessOverride: AiAccessLevel | null
    ring: OutputRingBuffer
    middleware: SessionToolsMiddleware | null
    outputUnsubscribe: (() => void) | null
    callbacks: AiTabCallbacks
    activeRun: { tool: string, summary: string, abort: () => void } | null
}

/**
 * Localhost MCP bridge allowing external AI clients to inspect and (when explicitly authorized per
 * tab) interact with live Tabby terminal sessions (local, SSH, serial, telnet).
 *
 * All per-tab authorizations live strictly in memory and default to `off`.
 */
@Injectable({ providedIn: 'root' })
export class AiBridgeService {
    private entries = new Map<BaseTerminalTabComponent<any>, AiTabEntry>()
    private byId = new Map<string, AiTabEntry>()
    private nextTabId = 1
    private router: McpRouter
    private server: McpHttpServer
    private logger: Logger
    private audit: AiAuditEntry[] = []
    private activePort = -1
    private syncing: Promise<void> = Promise.resolve()

    lastError: string | null = null

    constructor (
        private app: AppService,
        private config: ConfigService,
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private zone: NgZone,
        log: LogService,
    ) {
        this.logger = log.create('ai-bridge')
        this.router = new McpRouter('tabby-session-tools', '1.0.0', () => this.cfg.maxOutputChars)
        this.server = new McpHttpServer(this.router)
        this.registerTools()
        this.config.ready$.subscribe(() => { this.syncServer() })
        this.config.changed$.subscribe(() => { this.syncServer() })
        if (this.config.store?.sessionTools?.aiBridge) {
            setTimeout(() => { this.syncServer() })
        }
    }

    get cfg (): AiBridgeConfig {
        return getSessionToolsConfig(this.config).aiBridge
    }

    get running (): boolean {
        return this.server.running
    }

    get listeningPort (): number {
        return this.server.listeningPort
    }

    get token (): string {
        return this.cfg.token
    }

    /** Generates a fresh Bearer token and saves it */
    async regenerateToken (): Promise<string> {
        const next = generateMcpToken()
        this.cfg.token = next
        this.server.setToken(next)
        await this.config.save()
        return next
    }

    /** JSON snippet users can paste into MCP clients (Streamable HTTP) */
    clientConfigSnippet (): string {
        const port = this.listeningPort || this.cfg.port || 18423
        const serverConfig: Record<string, unknown> = {
            type: 'http',
            url: `http://127.0.0.1:${port}/mcp`,
        }
        if (this.cfg.requireAuth) {
            serverConfig.headers = {
                Authorization: `Bearer ${this.cfg.token || '<generate-token>'}`,
            }
        }
        return JSON.stringify({
            mcpServers: {
                tabby: serverConfig,
            },
        }, null, 2)
    }

    auditEntries (): readonly AiAuditEntry[] {
        return this.audit
    }

    clearAuditLog (): void {
        this.audit = []
    }

    /** Starts, restarts, or stops the local HTTP MCP server to match current config */
    syncServer (): Promise<void> {
        this.syncing = this.syncing.then(() => this.applyServerConfig()).catch(() => undefined)
        return this.syncing
    }

    private async applyServerConfig (): Promise<void> {
        const cfg = this.config.store?.sessionTools?.aiBridge as AiBridgeConfig | undefined
        if (!cfg) {
            return
        }
        if (!cfg.enabled) {
            this.activePort = -1
            if (this.server.running) {
                await this.server.stop()
            }
            this.zone.run(() => {
                this.lastError = null
            })
            this.refreshOutputTaps()
            return
        }
        if (cfg.requireAuth && !cfg.token) {
            cfg.token = generateMcpToken()
            this.config.save().catch(() => null)
        }
        this.server.setToken(cfg.token)
        this.server.setRequireAuth(cfg.requireAuth)
        const targetPort = Number.isFinite(cfg.port) && cfg.port >= 0 && cfg.port <= 65535 ? Math.floor(cfg.port) : 18423
        if (this.server.running && this.activePort === targetPort) {
            this.refreshOutputTaps()
            return
        }
        try {
            const bound = await this.server.start(targetPort, cfg.token, cfg.requireAuth)
            this.activePort = targetPort
            this.zone.run(() => {
                this.lastError = null
            })
            this.logger.info(`MCP server listening on http://127.0.0.1:${bound}/mcp`)
        } catch (error) {
            this.activePort = -1
            const msg = error instanceof Error ? error.message : String(error)
            this.zone.run(() => {
                this.lastError = msg
            })
            this.logger.error('Failed to start MCP server', error)
        }
        this.refreshOutputTaps()
    }

    /** Forces a restart of the local MCP server (e.g. retry after port conflict) */
    async restartServer (): Promise<void> {
        this.activePort = -1
        await this.syncServer()
    }

    /** Hooks a live session's middleware for output buffering and execution */
    attachSession (tab: BaseTerminalTabComponent<any>, middleware: SessionToolsMiddleware, callbacks: AiTabCallbacks): void {
        let entry = this.entries.get(tab)
        if (!entry) {
            const tabId = `tab-${this.nextTabId++}`
            entry = {
                tabId,
                tab,
                accessOverride: null,
                ring: new OutputRingBuffer(),
                middleware: null,
                outputUnsubscribe: null,
                callbacks,
                activeRun: null,
            }
            this.entries.set(tab, entry)
            this.byId.set(tabId, entry)
        } else {
            entry.outputUnsubscribe?.()
            entry.outputUnsubscribe = null
            entry.activeRun?.abort()
            entry.activeRun = null
            entry.callbacks = callbacks
        }
        entry.middleware = middleware
        this.attachTapIfNeeded(entry)
    }

    /** Unhooks middleware when a session closes or reconnects */
    detachSession (tab: BaseTerminalTabComponent<any>): void {
        const entry = this.entries.get(tab)
        if (!entry) {
            return
        }
        entry.outputUnsubscribe?.()
        entry.outputUnsubscribe = null
        entry.middleware = null
        entry.activeRun?.abort()
        entry.activeRun = null
    }

    /** Removes all state when a terminal tab closes */
    detachTab (tab: BaseTerminalTabComponent<any>): void {
        const entry = this.entries.get(tab)
        if (!entry) {
            return
        }
        this.detachSession(tab)
        this.entries.delete(tab)
        this.byId.delete(entry.tabId)
    }

    accessFor (tab: BaseTerminalTabComponent<any>): AiAccessLevel {
        const entry = this.entries.get(tab)
        if (!entry) {
            return 'off'
        }
        return this.effectiveAccess(entry)
    }

    setAccessFor (tab: BaseTerminalTabComponent<any>, level: AiAccessLevel): void {
        const entry = this.entries.get(tab)
        if (!entry) {
            return
        }
        entry.accessOverride = level
        if (level === 'off') {
            entry.activeRun?.abort()
            entry.activeRun = null
        }
        this.attachTapIfNeeded(entry)
    }

    private effectiveAccess (entry: AiTabEntry): AiAccessLevel {
        return entry.accessOverride ?? this.cfg.defaultAccess
    }

    isBusy (tab: BaseTerminalTabComponent<any>): boolean {
        return !!this.entries.get(tab)?.activeRun
    }

    activeRunSummary (tab: BaseTerminalTabComponent<any>): string | null {
        const run = this.entries.get(tab)?.activeRun
        return run ? `${run.tool}: ${run.summary}` : null
    }

    /** Aborts any in-flight AI command/wait on a tab */
    abortTab (tab: BaseTerminalTabComponent<any>): boolean {
        const entry = this.entries.get(tab)
        if (!entry?.activeRun) {
            return false
        }
        entry.activeRun.abort()
        entry.activeRun = null
        this.notifications.notice(this.translate.instant(_('Aborted AI action on "{name}"'), { name: tab.profile.name }))
        return true
    }

    /** Status-bar emergency action: aborts in-flight run if busy, otherwise revokes AI access on the tab */
    emergencyStop (tab: BaseTerminalTabComponent<any>): void {
        if (this.abortTab(tab)) {
            return
        }
        if (this.accessFor(tab) !== 'off') {
            this.setAccessFor(tab, 'off')
            this.notifications.notice(this.translate.instant(_('Revoked AI access on "{name}"'), { name: tab.profile.name }))
        }
    }

    authorizedTabs (): { tab: BaseTerminalTabComponent<any>, tabId: string, access: AiAccessLevel, busy: boolean }[] {
        const out: { tab: BaseTerminalTabComponent<any>, tabId: string, access: AiAccessLevel, busy: boolean }[] = []
        for (const entry of this.entries.values()) {
            const access = this.effectiveAccess(entry)
            if (access !== 'off') {
                out.push({ tab: entry.tab, tabId: entry.tabId, access, busy: !!entry.activeRun })
            }
        }
        return out
    }

    private refreshOutputTaps (): void {
        for (const entry of this.entries.values()) {
            this.attachTapIfNeeded(entry)
        }
    }

    private attachTapIfNeeded (entry: AiTabEntry): void {
        const shouldCapture = !!entry.middleware && (this.cfg.enabled || this.effectiveAccess(entry) !== 'off')
        if (shouldCapture && !entry.outputUnsubscribe && entry.middleware) {
            entry.outputUnsubscribe = entry.middleware.addOutputListener(data => {
                if (!entry.tab.alternateScreenActive) {
                    entry.ring.append(data)
                }
            })
        } else if (!shouldCapture && entry.outputUnsubscribe) {
            entry.outputUnsubscribe()
            entry.outputUnsubscribe = null
        }
    }

    private recordAudit (session: string, tool: string, summary: string, outcome: string): void {
        this.zone.run(() => {
            this.audit.unshift({
                at: Date.now(),
                session,
                tool,
                summary: summary.slice(0, 120),
                outcome,
            })
            if (this.audit.length > MAX_AUDIT_ENTRIES) {
                this.audit.length = MAX_AUDIT_ENTRIES
            }
        })
    }

    private describeTarget (tab: BaseTerminalTabComponent<any>): string | undefined {
        const options = (tab.profile.options ?? {}) as Record<string, unknown>
        if (tab.profile.type === 'ssh' && typeof options.host === 'string') {
            const user = typeof options.user === 'string' && options.user ? `${options.user}@` : ''
            const port = typeof options.port === 'number' && options.port !== 22 ? `:${options.port}` : ''
            return `${user}${options.host}${port}`
        }
        if (tab.profile.type === 'serial' && typeof options.port === 'string') {
            const baud = typeof options.baudrate === 'number' ? ` @ ${options.baudrate}` : ''
            return `${options.port}${baud}`
        }
        if (tab.profile.type === 'telnet' && typeof options.host === 'string') {
            const port = typeof options.port === 'number' ? `:${options.port}` : ''
            return `${options.host}${port}`
        }
        if (typeof options.cwd === 'string' && options.cwd) {
            return options.cwd
        }
        return undefined
    }

    private tabNumberOf (tab: BaseTerminalTabComponent<any>): number | undefined {
        const top = tab.parent instanceof SplitTabComponent ? tab.parent : tab
        const idx = this.app.tabs.indexOf(top)
        return idx >= 0 ? idx + 1 : undefined
    }

    private requireAuthorized (tabId: unknown, needWrite: boolean): AiTabEntry {
        const raw = typeof tabId === 'string' ? tabId.trim() : ''
        let entry: AiTabEntry | undefined = undefined

        if (!raw || raw === 'focused' || raw === 'active') {
            const authorized = [...this.entries.values()].filter(item => this.effectiveAccess(item) !== 'off')
            entry = authorized.find(item => item.callbacks.isFocused()) ?? (authorized.length === 1 ? authorized[0] : undefined)
            if (!entry) {
                throw new Error(authorized.length
                    ? 'No authorized terminal tab is currently focused. Call list_sessions and pass a specific tabId.'
                    : 'No terminal session is authorized for AI access. Authorize a tab from its right-click menu -> AI access, or change the default session access in settings.')
            }
        } else {
            entry = this.byId.get(raw)
        }

        const access = entry ? this.effectiveAccess(entry) : 'off'
        if (!entry || access === 'off') {
            throw new Error(`Session "${raw}" is not found or not authorized for AI access. Call list_sessions to see available tabs.`)
        }
        if (needWrite && access !== 'write') {
            throw new Error(`Session "${entry.tabId}" only allows read-only AI access. Switch it to "Read & execute" to send commands.`)
        }
        return entry
    }

    private readXtermScreen (tab: BaseTerminalTabComponent<any>, lines: number): {
        cols: number
        rows: number
        cursorX: number
        cursorY: number
        alternateScreen: boolean
        text: string
    } {
        if (!(tab.frontend instanceof XTermFrontend)) {
            throw new Error('Terminal frontend is not ready')
        }
        const xterm = tab.frontend.xterm
        const buffer = xterm.buffer.active
        // the rows read end at the last one that says anything, so none below it is left empty to trim
        const { startRow, endRow } = screenRows(buffer, xterm.rows, lines)
        const out: string[] = []
        for (let r = startRow; r <= endRow; r++) {
            const line = buffer.getLine(r)
            if (line) {
                out.push(line.translateToString(true))
            }
        }
        return {
            cols: xterm.cols,
            rows: xterm.rows,
            cursorX: buffer.cursorX,
            cursorY: buffer.cursorY,
            alternateScreen: tab.alternateScreenActive,
            text: out.join('\n'),
        }
    }

    /** The lines of a serial session as they are; undefined where there are none to read */
    private serialLinesOf (tab: BaseTerminalTabComponent<any>): { dtr: boolean, rts: boolean } | undefined {
        const session = tab.session as unknown as Partial<SerialLineSession> | null | undefined
        return typeof session?.dtr === 'boolean' && typeof session.rts === 'boolean' ? { dtr: session.dtr, rts: session.rts } : undefined
    }

    /** The serial session a tab holds, for a tool that sets its lines; it says when the tab is none, or is disconnected */
    private serialSessionOf (entry: AiTabEntry): SerialLineSession {
        const session = entry.tab.session as unknown as Partial<SerialLineSession> | null | undefined
        if (entry.tab.profile.type !== 'serial' || typeof session?.setLines !== 'function' || typeof session.holdBreak !== 'function') {
            throw new Error(`Session "${entry.tabId}" is not a serial one: its lines cannot be set.`)
        }
        if (!entry.tab.session?.open) {
            throw new Error(`Session "${entry.tabId}" is disconnected`)
        }
        return session as SerialLineSession
    }

    private async requestApproval (entry: AiTabEntry, toolName: string, command: string, risk: CommandRisk = assessCommandRisk(command)): Promise<{ allowed: boolean, reason?: string }> {
        if (this.cfg.approvalMode === 'never') {
            return { allowed: true }
        }
        const needsPrompt = this.cfg.approvalMode === 'always' || risk.level === 'high'
        if (!needsPrompt) {
            return { allowed: true }
        }
        const allowed = await this.zone.run(async () => {
            const modal = this.ngbModal.open(AiApproveModalComponent, { backdrop: 'static' })
            const instance = modal.componentInstance as AiApproveModalComponent
            instance.sessionName = entry.tab.profile.name
            instance.toolName = toolName
            instance.command = command
            instance.highRisk = risk.level === 'high'
            instance.riskReason = risk.reason ? this.translate.instant(risk.reason) : ''
            const result = await modal.result.catch(() => false)
            return result === true
        })
        return { allowed, reason: risk.reason }
    }

    private runnerHostFor (entry: AiTabEntry): CommandRunnerHost {
        return {
            isOpen: () => !!entry.tab.session?.open,
            isAlternateScreen: () => entry.tab.alternateScreenActive,
            lastOutputAt: () => entry.middleware?.lastOutputAt ?? 0,
            ring: entry.ring,
            send: payload => entry.callbacks.sendWithoutRecording(payload),
            now: () => Date.now(),
            setTimer: (cb, ms) => setTimeout(cb, ms),
            clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
        }
    }

    private registerTools (): void {
        this.router.registerTool({
            name: 'list_sessions',
            description: 'List open Tabby terminal sessions accessible to AI, including tabNumber (1-based tab bar index), title, profile name, type (local/ssh/serial/telnet), connection target (host/COM port), focused flag, access level, and for a serial session its DTR and RTS lines.',
            inputSchema: { type: 'object', properties: {} },
        }, () => {
            const sessions = this.authorizedTabs().map(item => {
                const entry = this.entries.get(item.tab)!
                return {
                    tabId: item.tabId,
                    tabNumber: this.tabNumberOf(item.tab),
                    title: item.tab.title || item.tab.profile.name,
                    name: item.tab.profile.name,
                    group: item.tab.profile.group || undefined,
                    type: item.tab.profile.type,
                    target: this.describeTarget(item.tab),
                    open: !!item.tab.session?.open,
                    access: item.access,
                    focused: entry.callbacks.isFocused(),
                    alternateScreen: item.tab.alternateScreenActive,
                    // the lines of a serial port as they are, for the tools that set them
                    lines: item.tab.profile.type === 'serial' ? this.serialLinesOf(item.tab) : undefined,
                    busy: item.busy,
                    latestSeq: entry.ring.latestSeq,
                }
            })
            this.recordAudit('-', 'list_sessions', '', `count=${sessions.length}`)
            return { sessions }
        })

        const tabIdSchema = {
            type: 'string',
            description: 'Session tabId from list_sessions. Omit or pass "focused" to target the currently focused authorized terminal tab.',
        }

        this.router.registerTool({
            name: 'read_screen',
            description: 'Read the visible terminal screen (and optional scrollback lines above it) as plain text.',
            inputSchema: {
                type: 'object',
                properties: {
                    tabId: tabIdSchema,
                    lines: { type: 'number', description: 'Number of lines to read, counted back from the last line the screen shows that says anything, usually the cursor (default 60, max 500)' },
                },
            },
        }, args => {
            const entry = this.requireAuthorized(args.tabId, false)
            const lines = typeof args.lines === 'number' && Number.isFinite(args.lines) ? Math.round(args.lines) : 60
            const screen = this.readXtermScreen(entry.tab, lines)
            this.recordAudit(entry.tab.profile.name, 'read_screen', `lines=${lines}`, 'ok')
            return screen
        })

        this.router.registerTool({
            name: 'read_output',
            description: 'Read incremental plain-text terminal output produced after `afterSeq`, or the recent tail if omitted. The unfinished last line (such as a prompt) is included only when it changed after `afterSeq`, so a prompt is not repeated from call to call.',
            inputSchema: {
                type: 'object',
                properties: {
                    tabId: tabIdSchema,
                    afterSeq: { type: 'number', description: 'Return output strictly after this sequence number (use nextSeq from a previous call)' },
                    maxLines: { type: 'number', description: 'Maximum lines to return (default 200)' },
                    maxChars: { type: 'number', description: 'Maximum characters to return (default from settings)' },
                },
            },
        }, args => {
            const entry = this.requireAuthorized(args.tabId, false)
            const maxLines = typeof args.maxLines === 'number' && Number.isFinite(args.maxLines) ? Math.round(args.maxLines) : 200
            const maxChars = typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)
                ? Math.min(this.cfg.maxOutputChars, Math.round(args.maxChars))
                : this.cfg.maxOutputChars
            const result = typeof args.afterSeq === 'number' && Number.isFinite(args.afterSeq)
                ? entry.ring.readAfter(Math.floor(args.afterSeq), maxLines, maxChars)
                : entry.ring.tail(maxLines, maxChars)
            this.recordAudit(entry.tab.profile.name, 'read_output', `afterSeq=${String(args.afterSeq ?? 'tail')}`, `lines=${result.lineCount}`)
            return result
        })

        this.router.registerTool({
            name: 'search_output',
            description: 'Search the session output ring buffer for a keyword or regular expression with surrounding context lines.',
            inputSchema: {
                type: 'object',
                required: ['pattern'],
                properties: {
                    tabId: tabIdSchema,
                    pattern: { type: 'string' },
                    isRegex: { type: 'boolean' },
                    caseSensitive: { type: 'boolean' },
                    contextLines: { type: 'number', description: 'Context lines before and after each match (0-10, default 2)' },
                    maxMatches: { type: 'number', description: 'Maximum matches to return (1-100, default 20)' },
                },
            },
        }, args => {
            const entry = this.requireAuthorized(args.tabId, false)
            const pattern = typeof args.pattern === 'string' ? args.pattern : ''
            if (!pattern) {
                throw new Error('Missing required argument: pattern')
            }
            const matches = entry.ring.search(pattern, {
                isRegex: !!args.isRegex,
                caseSensitive: !!args.caseSensitive,
                contextLines: typeof args.contextLines === 'number' ? args.contextLines : 2,
                maxMatches: typeof args.maxMatches === 'number' ? args.maxMatches : 20,
            })
            this.recordAudit(entry.tab.profile.name, 'search_output', pattern, `matches=${matches.length}`)
            return { matches, latestSeq: entry.ring.latestSeq }
        })

        this.router.registerTool({
            name: 'wait_for',
            description: 'Wait until new terminal output matches a substring or regular expression, or until timeout.',
            inputSchema: {
                type: 'object',
                required: ['pattern'],
                properties: {
                    tabId: tabIdSchema,
                    pattern: { type: 'string' },
                    isRegex: { type: 'boolean' },
                    caseSensitive: { type: 'boolean' },
                    timeoutMs: { type: 'number', description: 'Maximum wait time in milliseconds (default 30000, max 120000)' },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, false)
            const pattern = typeof args.pattern === 'string' ? args.pattern : ''
            if (!pattern) {
                throw new Error('Missing required argument: pattern')
            }
            if (entry.activeRun) {
                throw new Error(`Session "${entry.tabId}" already has an active AI operation in progress`)
            }
            const handle = startWaitFor(this.runnerHostFor(entry), {
                pattern,
                isRegex: !!args.isRegex,
                caseSensitive: !!args.caseSensitive,
                timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30_000,
                maxChars: this.cfg.maxOutputChars,
            })
            const runEntry = { tool: 'wait_for', summary: pattern, abort: handle.abort }
            entry.activeRun = runEntry
            try {
                const res = await handle.promise
                this.recordAudit(entry.tab.profile.name, 'wait_for', pattern, res.status)
                return res
            } finally {
                if (entry.activeRun === runEntry) {
                    entry.activeRun = null
                }
            }
        })

        this.router.registerTool({
            name: 'run_command',
            description: 'Send a command to a write-authorized terminal session, wait until it is over, and return only the new output. On a shell that echoes, the command counts as over once the prompt is back, so a command that takes long or prints nothing is told apart from one still running (settledBy: "prompt"); where no prompt can be made out, output at rest is the end (settledBy: "quiet"), and no output at all after firstOutputMs (settledBy: "none"). Refused during full-screen apps (use send_key instead).',
            inputSchema: {
                type: 'object',
                required: ['command'],
                properties: {
                    tabId: tabIdSchema,
                    command: { type: 'string' },
                    addNewLine: { type: 'boolean', description: 'Append carriage return (default true)' },
                    timeoutMs: { type: 'number', description: 'Max wait time in ms (default 30000, max 120000)' },
                    quietMs: { type: 'number', description: 'Output silence, in ms, taken as the end of a command where the prompt is unknown (default 600)' },
                    firstOutputMs: { type: 'number', description: 'How long to wait for output to begin, and for more after a pause once the prompt is known, in ms (default 5000, at most timeoutMs)' },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, true)
            const command = typeof args.command === 'string' ? args.command : ''
            if (!command.trim()) {
                throw new Error('Missing required argument: command')
            }
            if (entry.activeRun) {
                throw new Error(`Session "${entry.tabId}" already has an active AI operation in progress`)
            }
            if (entry.tab.alternateScreenActive) {
                this.recordAudit(entry.tab.profile.name, 'run_command', command, 'blocked:alt_screen')
                return {
                    status: 'alt_screen',
                    output: '',
                    nextSeq: entry.ring.latestSeq,
                    truncated: false,
                    message: 'A full-screen application (alternate screen) is active; use send_key instead.',
                }
            }
            const approval = await this.requestApproval(entry, 'run_command', command)
            if (!approval.allowed) {
                this.recordAudit(entry.tab.profile.name, 'run_command', command, 'denied_by_user')
                return {
                    isError: true,
                    content: [{ type: 'text', text: approval.reason ? `Command denied by user (${approval.reason})` : 'Command denied by user' }],
                }
            }
            const handle = startRunCommand(this.runnerHostFor(entry), {
                command,
                addNewLine: args.addNewLine !== false,
                timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30_000,
                quietMs: typeof args.quietMs === 'number' ? args.quietMs : 600,
                firstOutputMs: typeof args.firstOutputMs === 'number' ? args.firstOutputMs : 5000,
                maxChars: this.cfg.maxOutputChars,
            })
            const runEntry = { tool: 'run_command', summary: command, abort: handle.abort }
            entry.activeRun = runEntry
            try {
                const res = await handle.promise
                this.recordAudit(entry.tab.profile.name, 'run_command', command, res.status)
                return res
            } finally {
                if (entry.activeRun === runEntry) {
                    entry.activeRun = null
                }
            }
        })

        this.router.registerTool({
            name: 'send_input',
            description: 'Send raw text to a write-authorized terminal session without waiting for output to settle.',
            inputSchema: {
                type: 'object',
                required: ['text'],
                properties: {
                    tabId: tabIdSchema,
                    text: { type: 'string' },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, true)
            const text = typeof args.text === 'string' ? args.text : ''
            if (!text) {
                throw new Error('Missing required argument: text')
            }
            if (!entry.tab.session?.open) {
                throw new Error(`Session "${entry.tabId}" is disconnected`)
            }
            const approval = await this.requestApproval(entry, 'send_input', text)
            if (!approval.allowed) {
                this.recordAudit(entry.tab.profile.name, 'send_input', text, 'denied_by_user')
                return {
                    isError: true,
                    content: [{ type: 'text', text: approval.reason ? `Input denied by user (${approval.reason})` : 'Input denied by user' }],
                }
            }
            entry.callbacks.sendWithoutRecording(text)
            this.recordAudit(entry.tab.profile.name, 'send_input', text, 'sent')
            return { sent: true, bytes: Buffer.byteLength(text, 'utf8'), latestSeq: entry.ring.latestSeq }
        })

        this.router.registerTool({
            name: 'send_key',
            description: `Send a control or navigation key (e.g. ctrl-c, enter, esc, tab, up, down, q) to a write-authorized session. Works even in full-screen apps.`,
            inputSchema: {
                type: 'object',
                required: ['key'],
                properties: {
                    tabId: tabIdSchema,
                    key: { type: 'string', description: `Key name (${SUPPORTED_KEY_NAMES.slice(0, 12).join(', ')}, ...) or single printable ASCII character` },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, true)
            const key = typeof args.key === 'string' ? args.key : ''
            const seq = resolveKeySequence(key)
            if (seq === null) {
                throw new Error(`Unsupported key: "${key}"`)
            }
            if (!entry.tab.session?.open) {
                throw new Error(`Session "${entry.tabId}" is disconnected`)
            }
            // A key is input like any other: under "always ask" it is asked about too, or a key at
            // a time would be a way round asking
            const approval = await this.requestApproval(entry, 'send_key', key)
            if (!approval.allowed) {
                this.recordAudit(entry.tab.profile.name, 'send_key', key, 'denied_by_user')
                return {
                    isError: true,
                    content: [{ type: 'text', text: 'Key denied by user' }],
                }
            }
            entry.callbacks.sendWithoutRecording(seq)
            this.recordAudit(entry.tab.profile.name, 'send_key', key, 'sent')
            return { sent: true, key }
        })

        this.router.registerTool({
            name: 'serial_set_lines',
            description: 'Set the modem lines of a serial session: dtr (Data Terminal Ready) and rts (Request To Send), each raised (true) or lowered (false). A line left out stays as it is. Needs write access, and is asked about unless approvals are off: a low DTR resets many devices. list_sessions shows the lines as they are.',
            inputSchema: {
                type: 'object',
                properties: {
                    tabId: tabIdSchema,
                    dtr: { type: 'boolean', description: 'true raises DTR, false lowers it' },
                    rts: { type: 'boolean', description: 'true raises RTS, false lowers it' },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, true)
            const session = this.serialSessionOf(entry)
            const dtr = typeof args.dtr === 'boolean' ? args.dtr : undefined
            const rts = typeof args.rts === 'boolean' ? args.rts : undefined
            if (dtr === undefined && rts === undefined) {
                throw new Error('Give dtr, rts or both.')
            }
            const asked = [
                dtr === undefined ? '' : `DTR ${dtr ? 'raised' : 'lowered'}`,
                rts === undefined ? '' : `RTS ${rts ? 'raised' : 'lowered'}`,
            ].filter(Boolean).join(', ')
            // said as the user reads it in the question put to them; the audit keeps the English
            const shown = [
                dtr === undefined ? '' : this.translate.instant(dtr ? _('Raise {line}') : _('Lower {line}'), { line: 'DTR' }),
                rts === undefined ? '' : this.translate.instant(rts ? _('Raise {line}') : _('Lower {line}'), { line: 'RTS' }),
            ].filter(Boolean).join(', ')
            const approval = await this.requestApproval(entry, 'serial_set_lines', shown, SERIAL_LINES_RISK)
            if (!approval.allowed) {
                this.recordAudit(entry.tab.profile.name, 'serial_set_lines', asked, 'denied_by_user')
                return {
                    isError: true,
                    content: [{ type: 'text', text: 'Denied by user' }],
                }
            }
            try {
                await session.setLines({ dtr, rts })
            } catch (error) {
                const why = error instanceof Error ? error.message : String(error)
                this.recordAudit(entry.tab.profile.name, 'serial_set_lines', asked, `failed: ${why}`)
                throw new Error(`The port did not take the lines: ${why}`)
            }
            this.recordAudit(entry.tab.profile.name, 'serial_set_lines', asked, 'applied')
            return { tabId: entry.tabId, dtr: session.dtr, rts: session.rts }
        })

        this.router.registerTool({
            name: 'serial_break',
            description: `Hold the Break condition on a serial session for durationMs (default 300, at most ${MAX_BREAK_MS}), then let it go. Many devices take it as a reset or an interrupt. Needs write access, and is asked about unless approvals are off.`,
            inputSchema: {
                type: 'object',
                properties: {
                    tabId: tabIdSchema,
                    durationMs: { type: 'integer', description: `How long to hold Break, in milliseconds (default 300, at most ${MAX_BREAK_MS})` },
                },
            },
        }, async args => {
            const entry = this.requireAuthorized(args.tabId, true)
            const session = this.serialSessionOf(entry)
            const durationMs = args.durationMs === undefined ? 300 : Number(args.durationMs)
            if (!Number.isFinite(durationMs) || durationMs < 1 || durationMs > MAX_BREAK_MS) {
                throw new Error(`durationMs must be from 1 to ${MAX_BREAK_MS}.`)
            }
            const asked = `Break, ${durationMs} ms`
            const approval = await this.requestApproval(entry, 'serial_break', this.translate.instant(_('Break for {durationMs} ms'), { durationMs }), SERIAL_BREAK_RISK)
            if (!approval.allowed) {
                this.recordAudit(entry.tab.profile.name, 'serial_break', asked, 'denied_by_user')
                return {
                    isError: true,
                    content: [{ type: 'text', text: 'Denied by user' }],
                }
            }
            try {
                await session.holdBreak(durationMs)
            } catch (error) {
                const why = error instanceof Error ? error.message : String(error)
                this.recordAudit(entry.tab.profile.name, 'serial_break', asked, `failed: ${why}`)
                throw new Error(`The port did not take Break: ${why}`)
            }
            this.recordAudit(entry.tab.profile.name, 'serial_break', asked, 'held')
            return { tabId: entry.tabId, held: true, durationMs }
        })
    }
}
