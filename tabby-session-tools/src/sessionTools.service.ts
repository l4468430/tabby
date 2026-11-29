import { Injectable } from '@angular/core'
import * as path from 'path'
import { Observable, Subject, Subscription } from 'rxjs'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import {
    AppService,
    BaseTabComponent,
    ConfigService,
    HotkeysService,
    LogService,
    Logger,
    NotificationsService,
    PlatformService,
    SelectorService,
    SplitTabComponent,
    TranslateService,
} from 'tabby-core'
import { BaseSession, BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { getSessionToolsConfig, resolveLogSettings, type EffectiveLogSettings, type QuickCommand, type SessionToolsConfig } from './api'
import { SessionToolsMiddleware } from './middleware/sessionToolsMiddleware'
import { buildLogFilePath, logFileNameContextFromProfile, resolveLogDirectory } from './logging/logFileName'
import { formatTimestamp } from './logging/timestamp'
import { compileHighlightRules, highlightLine } from './processing/highlight'
import type { LineProcessorOptions } from './processing/lineProcessor'

/** What this plugin keeps for one terminal tab */
interface TabState {
    middleware: SessionToolsMiddleware | null
    inputSubscription: Subscription | null
    /** Set when logging was started or stopped by hand; overrides the automatic rule on reconnect */
    manualOverride: 'on' | 'off' | null
    errorReported: boolean
}

/** The part of the compose bar other code needs */
export interface ComposeBarHandle {
    focus: () => void
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SessionToolsService {
    private states = new Map<BaseTerminalTabComponent<any>, TabState>()
    private composeBars = new Map<BaseTerminalTabComponent<any>, ComposeBarHandle>()
    private loggingChanged = new Subject<BaseTerminalTabComponent<any>>()
    private logger: Logger

    /** Emits a tab whenever logging for it starts or stops */
    get loggingChanged$ (): Observable<BaseTerminalTabComponent<any>> {
        return this.loggingChanged.asObservable()
    }

    constructor (
        private config: ConfigService,
        private app: AppService,
        hotkeys: HotkeysService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private platform: PlatformService,
        private selector: SelectorService,
        log: LogService,
    ) {
        this.logger = log.create('session-tools')

        hotkeys.hotkey$.subscribe(hotkey => this.onHotkey(hotkey))
        // highlighting rules and the timestamp format can change while sessions are open
        this.config.changed$.subscribe(() => this.reconfigureProcessors())
    }

    /** The plugin's config section */
    get tools (): SessionToolsConfig {
        return getSessionToolsConfig(this.config)
    }

    /** What the log settings of a profile amount to, global defaults and per-profile overrides merged */
    logSettingsFor (tab: BaseTerminalTabComponent<any>): EffectiveLogSettings {
        return resolveLogSettings(this.tools, tab.profile)
    }

    /** Hooks the tab's session. Called synchronously, before the session's buffered output is released */
    attachToTab (tab: BaseTerminalTabComponent<any>): void {
        this.connectSession(tab, this.stateFor(tab))
    }

    /** Called when the tab switched to another session (reconnect) or lost it */
    onSessionChanged (tab: BaseTerminalTabComponent<any>): void {
        const state = this.states.get(tab)
        if (state) {
            this.connectSession(tab, state)
        }
    }

    detachFromTab (tab: BaseTerminalTabComponent<any>): void {
        const state = this.states.get(tab)
        if (state) {
            this.disconnectSession(state)
            this.states.delete(tab)
        }
        this.composeBars.delete(tab)
    }

    registerComposeBar (tab: BaseTerminalTabComponent<any>, bar: ComposeBarHandle): void {
        this.composeBars.set(tab, bar)
    }

    unregisterComposeBar (tab: BaseTerminalTabComponent<any>, bar: ComposeBarHandle): void {
        if (this.composeBars.get(tab) === bar) {
            this.composeBars.delete(tab)
        }
    }

    get composeBarEnabled (): boolean {
        return this.tools.compose.enabled
    }

    setComposeBarEnabled (enabled: boolean): void {
        this.tools.compose.enabled = enabled
        this.config.save()
    }

    toggleComposeBar (): void {
        this.setComposeBarEnabled(!this.composeBarEnabled)
    }

    /** The configured quick commands that have something to send */
    quickCommands (): QuickCommand[] {
        return this.tools.quickCommands.filter(command => command.name.trim() && command.command)
    }

    /** Sends a quick command to a terminal pane, or to the one the user is working in */
    sendQuickCommand (command: QuickCommand, target: BaseTerminalTabComponent<any>|null = this.getFocusedTerminalTab()): void {
        if (!target) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before running a quick command')))
            return
        }
        target.sendInput(command.command + (command.addNewLine ? '\r' : ''))
    }

    /** Lets the user pick a quick command from a list */
    async showQuickCommands (): Promise<void> {
        const commands = this.quickCommands()
        if (!commands.length) {
            this.notifications.notice(this.translate.instant(_('No quick commands configured yet')))
            return
        }
        // pick the pane now: the list takes the focus while it is open
        const target = this.getFocusedTerminalTab()
        const command = await this.selector.show<QuickCommand>(
            this.translate.instant(_('Quick commands')),
            commands.map(item => ({ name: item.name, description: item.command, result: item })),
        ).catch(() => null)
        if (command) {
            this.sendQuickCommand(command, target)
        }
    }

    isLogging (tab: BaseTerminalTabComponent<any>): boolean {
        return this.states.get(tab)?.middleware?.logging ?? false
    }

    /** Path of the log file currently written for the tab, if any */
    getLogFilePath (tab: BaseTerminalTabComponent<any>): string | null {
        return this.states.get(tab)?.middleware?.logFilePath ?? null
    }

    /** Starts recording the tab's session and keeps recording across reconnects */
    startLogging (tab: BaseTerminalTabComponent<any>): void {
        const state = this.stateFor(tab)
        state.manualOverride = 'on'
        this.startLoggingInState(tab, state)
        const filePath = this.getLogFilePath(tab)
        if (filePath) {
            this.notifications.info(
                this.translate.instant(_('Recording session log')),
                filePath,
            )
        }
    }

    /** Stops recording and does not start again automatically on reconnect */
    stopLogging (tab: BaseTerminalTabComponent<any>): void {
        const state = this.stateFor(tab)
        state.manualOverride = 'off'
        if (state.middleware?.logging) {
            state.middleware.stopLogging()
            this.loggingChanged.next(tab)
        }
        this.notifications.notice(this.translate.instant(_('Session log stopped')))
    }

    toggleLogging (tab: BaseTerminalTabComponent<any>): void {
        if (this.isLogging(tab)) {
            this.stopLogging(tab)
        } else {
            this.startLogging(tab)
        }
    }

    /** Directory the tab's logs go to */
    getLogDirectory (tab: BaseTerminalTabComponent<any>): string {
        const filePath = this.getLogFilePath(tab)
        if (filePath) {
            return path.dirname(filePath)
        }
        return resolveLogDirectory(this.logSettingsFor(tab).directory)
    }

    openLogFolder (tab: BaseTerminalTabComponent<any>): void {
        this.platform.openPath(this.getLogDirectory(tab))
    }

    /** The terminal pane the user is working in, if any */
    getFocusedTerminalTab (): BaseTerminalTabComponent<any>|null {
        let tab: BaseTabComponent|null = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab instanceof BaseTerminalTabComponent ? tab : null
    }

    private stateFor (tab: BaseTerminalTabComponent<any>): TabState {
        let state = this.states.get(tab)
        if (!state) {
            state = { middleware: null, inputSubscription: null, manualOverride: null, errorReported: false }
            this.states.set(tab, state)
        }
        return state
    }

    private connectSession (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        this.disconnectSession(state)
        const session: BaseSession|null = tab.session
        if (!session) {
            return
        }

        const middleware = new SessionToolsMiddleware()
        state.middleware = middleware
        session.middleware.push(middleware)
        middleware.configureProcessor(this.processorOptions(tab))
        state.inputSubscription = session.middleware.outputToSession$.subscribe(data => {
            // read on every keystroke so the setting applies without reconnecting
            if (this.logSettingsFor(tab).logInput) {
                middleware.writeInput(data)
            }
        })

        if (state.manualOverride ? state.manualOverride === 'on' : this.logSettingsFor(tab).autoStart) {
            this.startLoggingInState(tab, state)
        }
    }

    private disconnectSession (state: TabState): void {
        state.inputSubscription?.unsubscribe()
        state.inputSubscription = null
        // also closes the log file, in case the session was not destroyed
        state.middleware?.close()
        state.middleware = null
    }

    /** Per-line processing of a session's output: on-screen timestamps and keyword highlighting, as configured */
    private processorOptions (tab: BaseTerminalTabComponent<any>): LineProcessorOptions|null {
        const tools = this.tools
        const rules = tools.highlight.enabled ? compileHighlightRules(tools.highlight.rules) : []
        const stampLines = tools.timestamp.inTerminal
        if (!rules.length && !stampLines) {
            return null
        }
        return {
            linePrefix: stampLines ? () => `\x1b[90m[${formatTimestamp(tools.timestamp.format)}]\x1b[0m ` : undefined,
            transformLine: rules.length ? line => highlightLine(line, rules) : undefined,
            // full-screen programs address the screen instead of writing lines
            bypassed: () => tab.alternateScreenActive,
            // processing can begin while a session is already showing a prompt: what comes next continues that line
            startsAtLineStart: !(tab.frontend instanceof XTermFrontend) || tab.frontend.xterm.buffer.active.cursorX === 0,
        }
    }

    private reconfigureProcessors (): void {
        for (const [tab, state] of this.states) {
            state.middleware?.configureProcessor(this.processorOptions(tab))
        }
    }

    private startLoggingInState (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        const middleware = state.middleware
        if (!middleware || middleware.logging) {
            return
        }
        const settings = this.logSettingsFor(tab)
        const tools = this.tools
        const logger = middleware.startLogging({
            filePath: buildLogFilePath(settings.directory, settings.fileNamePattern, logFileNameContextFromProfile(tab.profile)),
            onExistingFile: settings.onExistingFile,
            linePrefix: settings.lineTimestamp ? () => `[${formatTimestamp(tools.timestamp.format)}]` : undefined,
            sessionDescription: `${tab.profile.type}: ${tab.profile.name}`,
            onError: error => this.reportLoggingError(tab, state, error),
        })
        if (!logger.active) {
            this.reportLoggingError(tab, state, logger.error)
            return
        }
        state.errorReported = false
        this.logger.info(`Logging ${tab.profile.name} to ${logger.filePath}`)
        this.loggingChanged.next(tab)
    }

    private reportLoggingError (tab: BaseTerminalTabComponent<any>, state: TabState, error: Error|null): void {
        this.loggingChanged.next(tab)
        if (state.errorReported || !error) {
            return
        }
        state.errorReported = true
        this.logger.error('Cannot write the session log', error)
        this.notifications.error(this.translate.instant(_('Cannot write the session log')), error.message)
    }

    private onHotkey (hotkey: string): void {
        switch (hotkey) {
            case 'session-tools.toggle-logging': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.toggleLogging(tab)
                }
                break
            }
            case 'session-tools.toggle-compose-bar':
                this.toggleComposeBar()
                break
            case 'session-tools.focus-compose-bar': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    if (!this.tools.compose.enabled) {
                        this.setComposeBarEnabled(true)
                    }
                    // a bar that was just enabled needs a moment before it can take the focus
                    setTimeout(() => this.composeBars.get(tab)?.focus(), 50)
                }
                break
            }
            case 'session-tools.quick-commands':
                this.showQuickCommands()
                break
        }
    }
}
