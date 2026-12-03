import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { SelectorService, StatusBarItem, StatusBarItemProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { formatDuration } from './duration'
import { ENCODINGS } from './middleware/encodingMiddleware'
import { quickCommandPreview } from './quick/quickSend'
import { SessionToolsService } from './sessionTools.service'

/** The status bar entries of the session tools: connection, log, encoding, broadcast, cursor, lock keys */
@Injectable()
export class SessionToolsStatusBar extends StatusBarItemProvider {
    constructor (
        private tools: SessionToolsService,
        private translate: TranslateService,
        private selector: SelectorService,
    ) {
        super()
    }

    provide (): StatusBarItem[] {
        const t = (text: string, params?: Record<string, unknown>) => this.translate.instant(text, params)
        const tab = () => this.tools.getFocusedTerminalTab()
        const logging = () => {
            const current = tab()
            return !!current && this.tools.isLogging(current)
        }
        return [
            {
                id: 'connection',
                weight: 0,
                text: () => {
                    const current = tab()
                    if (!current) {
                        return null
                    }
                    const connected = this.tools.connectedFor(current)
                    return `${this.typeName(current.profile.type)} ${this.sessionName(current)}${connected === null ? '' : ` · ${formatDuration(connected)}`}`
                },
                tooltip: () => t('The session you are working in, and for how long it has been connected'),
            },
            {
                id: 'log',
                weight: 1,
                text: () => (tab() ? (logging() ? `● ${t('Log')}` : `○ ${t('Log')}`) : null),
                'class': () => (logging() ? 'recording' : ''),
                tooltip: () => {
                    const current = tab()
                    const file = current ? this.tools.getLogFilePath(current) : null
                    return file ? t('Recording to {file} - click to stop', { file }) : t('Click to record this session')
                },
                click: () => {
                    const current = tab()
                    if (current) {
                        this.tools.toggleLogging(current)
                    }
                },
            },
            {
                id: 'encoding',
                weight: 2,
                text: () => (tab() ? this.tools.encodingFor(tab()!).toUpperCase() : null),
                tooltip: () => t('Character encoding - click to change'),
                click: () => { this.pickEncoding().catch(() => null) },
            },
            {
                id: 'broadcast',
                weight: 3,
                text: () => {
                    const count = this.tools.broadcastSessions().length
                    return count ? `${t('Broadcast')} ${count}` : null
                },
                tooltip: () => t('{count} sessions receive what is typed in the broadcast mode - click to start it', { count: this.tools.broadcastSessions().length }),
                click: () => {
                    const current = tab()
                    if (current) {
                        this.tools.startBroadcastInput(current)
                    }
                },
            },
            {
                id: 'repeat-send',
                weight: 4,
                text: () => {
                    const current = tab()
                    const own = current ? this.tools.repeatStateFor(current) : null
                    if (own) {
                        const progress = own.maxRuns > 0 ? `${own.sentCount}/${own.maxRuns}` : String(own.sentCount)
                        const seconds = own.intervalMs / 1000
                        const pause = own.waiting === 'output'
                            ? ` · ${t(_('waiting'))}`
                            : (own.waiting === 'alternate-screen' ? ` · ${t(_('paused'))}` : '')
                        return `↻ ${progress} · ${seconds}s${pause}`
                    }
                    const others = this.tools.activeRepeatTabs()
                    if (others.length) {
                        return `↻ ${t(_('{count} repeating'), { count: others.length })}`
                    }
                    return null
                },
                'class': () => 'recording',
                tooltip: () => {
                    const current = tab()
                    const own = current ? this.tools.repeatStateFor(current) : null
                    if (own) {
                        const cmd = quickCommandPreview(own.text, 50)
                        if (own.waiting === 'alternate-screen') {
                            return t(_('Repeat send paused (full-screen app active): {command} - click to stop'), { command: cmd })
                        }
                        if (own.waiting === 'output') {
                            return t(_('Repeat send waiting for output to settle: {command} - click to stop'), { command: cmd })
                        }
                        return t(_('Repeating "{command}" every {seconds}s - click to stop'), { command: cmd, seconds: own.intervalMs / 1000 })
                    }
                    const others = this.tools.activeRepeatTabs()
                    if (others.length === 1) {
                        return t(_('Repeat send running in "{name}" - click to view'), { name: others[0].tab.profile.name })
                    }
                    return t(_('Repeat send running in {count} sessions - click to view'), { count: others.length })
                },
                click: () => {
                    const current = tab()
                    if (current && this.tools.repeatStateFor(current)) {
                        this.tools.stopRepeatSend(current)
                        return
                    }
                    this.pickActiveRepeatTab().catch(() => null)
                },
            },
            {
                id: 'ai-bridge',
                weight: 5,
                text: () => {
                    const current = tab()
                    if (current) {
                        if (this.tools.aiBridge.isBusy(current)) {
                            return `AI · ${t(_('running'))}`
                        }
                        const access = this.tools.aiBridge.accessFor(current)
                        if (access === 'write') {
                            return `AI · ${t(_('execute'))}`
                        }
                        if (access === 'read') {
                            return `AI · ${t(_('read-only'))}`
                        }
                    }
                    const others = this.tools.aiBridge.authorizedTabs()
                    if (others.length) {
                        return `AI · ${others.length}`
                    }
                    return null
                },
                'class': () => {
                    const current = tab()
                    if (current) {
                        if (this.tools.aiBridge.isBusy(current) || this.tools.aiBridge.accessFor(current) === 'write') {
                            return 'recording'
                        }
                        if (this.tools.aiBridge.accessFor(current) === 'read') {
                            return 'active'
                        }
                    }
                    const others = this.tools.aiBridge.authorizedTabs()
                    return others.some(item => item.busy || item.access === 'write') ? 'recording' : 'active'
                },
                tooltip: () => {
                    const current = tab()
                    if (current) {
                        const summary = this.tools.aiBridge.activeRunSummary(current)
                        if (summary) {
                            return t(_('AI running ({summary}) - click to abort'), { summary })
                        }
                        const access = this.tools.aiBridge.accessFor(current)
                        if (access === 'write') {
                            return t(_('AI can read and execute commands in this session - click to revoke'))
                        }
                        if (access === 'read') {
                            return t(_('AI can read this session - click to revoke'))
                        }
                    }
                    const others = this.tools.aiBridge.authorizedTabs()
                    if (others.length === 1) {
                        return t(_('AI access enabled in "{name}" - click to view'), { name: others[0].tab.profile.name })
                    }
                    return t(_('AI access enabled in {count} sessions - click to view'), { count: others.length })
                },
                click: () => {
                    const current = tab()
                    if (current && (this.tools.aiBridge.isBusy(current) || this.tools.aiBridge.accessFor(current) !== 'off')) {
                        this.tools.aiBridge.emergencyStop(current)
                        return
                    }
                    this.pickAuthorizedAiTab().catch(() => null)
                },
            },
            {
                id: 'command-recording',
                weight: 6,
                text: () => {
                    const current = tab()
                    if (current && this.tools.isRecordingCommands(current)) {
                        return `● ${t(_('Rec'))} ${this.tools.recordedCommandCount(current)}`
                    }
                    const others = this.tools.activeRecordingTabs()
                    if (others.length) {
                        return `● ${t(_('Rec'))} (${others.length})`
                    }
                    return null
                },
                'class': () => 'recording',
                tooltip: () => {
                    const current = tab()
                    if (current && this.tools.isRecordingCommands(current)) {
                        return t(_('Recording commands ({count} captured) - click to stop and save'), {
                            count: this.tools.recordedCommandCount(current),
                        })
                    }
                    const others = this.tools.activeRecordingTabs()
                    if (others.length === 1) {
                        return t(_('Recording commands in "{name}" - click to view'), { name: others[0].tab.profile.name })
                    }
                    return t(_('Recording commands in {count} sessions - click to view'), { count: others.length })
                },
                click: () => {
                    const current = tab()
                    if (current && this.tools.isRecordingCommands(current)) {
                        this.tools.stopCommandRecording(current).catch(() => null)
                        return
                    }
                    const others = this.tools.activeRecordingTabs()
                    if (others.length) {
                        this.tools.focusTerminalTab(others[0].tab)
                    }
                },
            },
            {
                id: 'cursor',
                weight: 10,
                text: () => {
                    const buffer = (tab()?.frontend as XTermFrontend | undefined)?.xterm.buffer.active
                    return buffer ? `${buffer.cursorY + 1},${buffer.cursorX + 1}` : null
                },
                tooltip: () => t('Cursor position: row, column'),
            },
            { id: 'caps', weight: 11, text: () => (this.tools.capsLock ? 'CAPS' : null), tooltip: () => t('Caps Lock is on') },
            { id: 'num', weight: 12, text: () => (this.tools.numLock ? 'NUM' : null), tooltip: () => t('Num Lock is on') },
        ]
    }

    /**
     * What to call the session: the port and rate of a serial connection, which say more than
     * the driver's description its profile may be named after; other profiles by their name.
     */
    private sessionName (tab: BaseTerminalTabComponent<any>): string {
        if (tab.profile.type === 'serial') {
            const options = (tab.profile.options ?? {}) as { port?: string|null, baudrate?: number|null }
            const port = options.port?.trim()
            if (port) {
                const name = options.baudrate ? `${port} @ ${options.baudrate}` : port
                // a name of the user's own, rather than one made from the port, is kept in front
                const custom = tab.profile.name.trim()
                return custom && !/^(serial|串口|串列)[：:\s]/i.test(custom) && !custom.startsWith(port) ? `${custom} (${name})` : name
            }
        }
        return tab.profile.name
    }

    private typeName (type: string): string {
        switch (type) {
            case 'ssh':
                return 'SSH'
            case 'telnet':
                return 'Telnet'
            case 'serial':
                return this.translate.instant(_('Serial'))
            case 'local':
                return this.translate.instant(_('Local'))
            default:
                return type.toUpperCase()
        }
    }

    private async pickEncoding (): Promise<void> {
        const current = this.tools.getFocusedTerminalTab()
        if (!current) {
            return
        }
        const active = this.tools.encodingFor(current)
        const encoding = await this.selector.show<string>(
            this.translate.instant(_('Character encoding')),
            ENCODINGS.map((info, index) => ({
                name: this.translate.instant(info.label),
                description: info.id === active ? '✓' : info.id,
                result: info.id,
                weight: index,
            })),
        ).catch(() => null)
        if (encoding) {
            await this.tools.setEncodingFor(current, encoding)
        }
    }

    private async pickActiveRepeatTab (): Promise<void> {
        const active = this.tools.activeRepeatTabs()
        if (!active.length) {
            return
        }
        if (active.length === 1) {
            this.tools.focusTerminalTab(active[0].tab)
            return
        }
        const chosen = await this.selector.show<typeof active[number]>(
            this.translate.instant(_('Active repeat sends')),
            active.map((item, index) => ({
                name: `${item.tab.profile.name} — ${item.state.label}`,
                description: `${item.state.sentCount}${item.state.maxRuns > 0 ? `/${item.state.maxRuns}` : ''} · ${item.state.intervalMs / 1000}s`,
                result: item,
                weight: index,
            })),
        ).catch(() => null)
        if (chosen) {
            this.tools.focusTerminalTab(chosen.tab)
        }
    }

    private async pickAuthorizedAiTab (): Promise<void> {
        const active = this.tools.aiBridge.authorizedTabs()
        if (!active.length) {
            return
        }
        if (active.length === 1) {
            this.tools.focusTerminalTab(active[0].tab)
            return
        }
        const chosen = await this.selector.show<typeof active[number]>(
            this.translate.instant(_('AI-authorized sessions')),
            active.map((item, index) => ({
                name: item.tab.profile.name,
                description: item.busy ? this.translate.instant(_('running')) : item.access,
                result: item,
                weight: index,
            })),
        ).catch(() => null)
        if (chosen) {
            this.tools.focusTerminalTab(chosen.tab)
        }
    }
}
