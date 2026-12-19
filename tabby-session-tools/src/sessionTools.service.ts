import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import * as path from 'path'
import { Observable, Subject, Subscription, fromEvent, first } from 'rxjs'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import {
    AppService,
    BaseTabComponent,
    ConfigService,
    HotkeysService,
    LogService,
    Logger,
    MenuItemOptions,
    NotificationsService,
    PlatformService,
    SelectorService,
    SplitTabComponent,
    TranslateService,
    type Profile,
} from 'tabby-core'
import { BaseSession, BaseTerminalTabComponent, MultifocusService, UTF8SplitterMiddleware, XTermFrontend } from 'tabby-terminal'

import {
    DEFAULT_ENCODING,
    DEFAULT_PROFILE_SETTINGS,
    getSessionToolsConfig,
    getProfileSettings,
    resolveSettings,
    setProfileSettings,
    type EffectiveLogSettings,
    type EffectiveSettings,
    type QuickCommand,
    type SessionToolsConfig,
    type SessionToolsProfileSettings,
} from './api'
import { EncodingMiddleware, normalizeEncoding } from './middleware/encodingMiddleware'
import { SessionToolsMiddleware } from './middleware/sessionToolsMiddleware'
import { composeDelays, composePayloads, ComposeSendScope } from './compose/composeSend'
import { CommandEntry, CommandHistory, CommandRecorder } from './history/commandHistory'
import { CommandSuggester, SuggesterHost } from './suggest/commandSuggester'
import type { Screen } from './suggest/suggest'
import { fillPlaceholders, findPlaceholders } from './quick/placeholders'
import {
    cleanCapturedCommand,
    quickCommandDelays,
    quickCommandPayloads,
    quickCommandPreview,
    suggestedQuickCommandName,
} from './quick/quickSend'
import { PlaceholderModalComponent, PlaceholderModalResult } from './quick/placeholderModal.component'
import { isLikelyPasswordPrompt, MacroRecorder } from './quick/macroRecorder'
import { askQuickCommand } from './quick/quickCommandEditor'
import { locateQuickCommand, moveAt, withoutQuickCommands, type QuickCommandOwner, type QuickCommandPlace } from './quick/quickCommandList'
import { RepeatSendConfig, RepeatSender, RepeatSendState, RepeatStopReason } from './repeat/repeatSender'
import { RepeatSendModalComponent, RepeatSendModalResult } from './repeat/repeatSendModal.component'
import { TriggerEngine, triggerRuleActive } from './triggers/triggerEngine'
import { AiBridgeService } from './ai/aiBridge.service'
import { LogViewerTabComponent } from './logViewer/logViewerTab.component'
import { buildLogFilePath, logFileNameContextFromProfile, patternVariesByTime, resolveLogDirectory, rotatedLogFilePath, suffixedLogFilePath } from './logging/logFileName'
import { pruneLogs, PruneLogsResult } from './logging/logRetention'
import { MemoryStorage } from './compose/composeHistory'
import { formatTimestamp } from './logging/timestamp'
import { compileHighlightRules, highlightLine } from './processing/highlight'
import type { LineProcessorOptions } from './processing/lineProcessor'

/** Key of the localStorage entry that keeps the broadcast sessions' profile ids across restarts */
const BROADCAST_PROFILES_KEY = 'sessionTools.broadcastProfiles'
/** Key of the localStorage entry that keeps what was entered for quick command placeholders */
const QUICK_INPUTS_KEY = 'sessionTools.quickCommandInputs'
/** Key of the localStorage entry that keeps the commands typed into terminals */
const COMMAND_HISTORY_KEY = 'sessionTools.commandHistory'
/** How long the output must have come to rest for the prompt to be made out, in milliseconds */
const SUGGEST_REST_MS = 150
/** How often the logs older than the retention setting keeps are looked for while the app goes on */
const LOG_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000

/** window.localStorage, which refuses to work in a few setups; failing to persist must never break the app */
class LocalStorage {
    get (key: string): string | null {
        try {
            return window.localStorage.getItem(key)
        } catch {
            return null
        }
    }

    set (key: string, value: string): void {
        try {
            window.localStorage.setItem(key, value)
        } catch {
            // give up silently
        }
    }

    remove (key: string): void {
        try {
            window.localStorage.removeItem(key)
        } catch {
            // give up silently
        }
    }
}

/** What this plugin keeps for one terminal tab */
interface TabState {
    middleware: SessionToolsMiddleware | null
    /** Converts between the session's encoding and UTF-8; null while there is no session */
    encoding: EncodingMiddleware | null
    /** When the current session connected, for the status bar */
    openedAt: number | null
    /** Collects the line being typed, for the command history */
    recorder: CommandRecorder
    /** Records a sequence of submitted commands on demand to save as a quick command */
    macroRecorder: MacroRecorder | null
    inputSubscription: Subscription | null
    sessionClosedSubscription: Subscription | null
    /** Delayed line-by-line writes waiting to be sent to this tab */
    pendingSendTimers: Set<ReturnType<typeof setTimeout>>
    /** Active per-session repeated send timer, if any */
    repeatSender: RepeatSender | null
    /** Passive output trigger matcher for this tab */
    triggerEngine: TriggerEngine | null
    triggerUnsubscribe: (() => void) | null
    /** > 0 while automated repeated input is being pushed, so it does not pollute command history */
    suppressRecording: number
    /** Set when logging was started or stopped by hand; overrides the automatic rule on reconnect */
    manualOverride: 'on' | 'off' | null
    /** The log was paused by hand; a session that reconnects is still not recorded until it is resumed */
    loggingPaused: boolean
    errorReported: boolean
    /** Suggests the rest of a command from the history as it is typed */
    suggester: CommandSuggester | null
    suggesterSubscriptions: Subscription[]
    suggestRestTimer: ReturnType<typeof setTimeout> | null
    /** When the terminal last changed, as far as the suggester was told; the output has come to rest a little after it */
    suggestLastChange: number
    /** Whether a look at the screen is queued for the end of what is going on */
    suggestRefreshQueued: boolean
}

/** The part of the compose bar other code needs */
export interface ComposeBarHandle {
    focus: () => void
    text: string
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SessionToolsService {
    private states = new Map<BaseTerminalTabComponent<any>, TabState>()
    private persistentStorage = new LocalStorage()
    private volatileStorage = new MemoryStorage()
    private composeBars = new Map<BaseTerminalTabComponent<any>, ComposeBarHandle>()
    /** Whether the Caps Lock and Num Lock keys are on, as the last key event reported them */
    capsLock = false
    numLock = false
    private loggingChanged = new Subject<BaseTerminalTabComponent<any>>()
    private commandRecordingChanged = new Subject<BaseTerminalTabComponent<any>>()
    private quickCommandsRequested = new Subject<void>()
    private broadcastTabs = new Set<BaseTerminalTabComponent<any>>()
    private broadcastChanged = new Subject<void>()
    private logger: Logger

    /** Emits a tab whenever logging for it starts or stops */
    get loggingChanged$ (): Observable<BaseTerminalTabComponent<any>> {
        return this.loggingChanged.asObservable()
    }

    /** Emits a tab whenever command recording for it starts, captures a command, or stops */
    get commandRecordingChanged$ (): Observable<BaseTerminalTabComponent<any>> {
        return this.commandRecordingChanged.asObservable()
    }

    /** Emits when the user asks to open or focus the quick commands panel (e.g. via hotkey) */
    get quickCommandsRequested$ (): Observable<void> {
        return this.quickCommandsRequested.asObservable()
    }

    /** Emits whenever sessions are added to or removed from the broadcast set */
    get broadcastChanged$ (): Observable<void> {
        return this.broadcastChanged.asObservable()
    }

    constructor (
        private config: ConfigService,
        private app: AppService,
        hotkeys: HotkeysService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private platform: PlatformService,
        private selector: SelectorService,
        private multifocus: MultifocusService,
        private ngbModal: NgbModal,
        public aiBridge: AiBridgeService,
        log: LogService,
    ) {
        this.logger = log.create('session-tools')

        hotkeys.hotkey$.subscribe(hotkey => this.onHotkey(hotkey))
        // highlighting rules and the timestamp format can change while sessions are open
        this.config.changed$.subscribe(() => this.reconfigureProcessors())
        // for the status bar: the lock keys, as the keyboard reports them
        document.addEventListener('keydown', this.trackLockKeys)
        document.addEventListener('keyup', this.trackLockKeys)
        // the logs older than the retention setting keeps are removed once the app is up
        this.scheduleLogPruning()
    }

    private readonly trackLockKeys = (event: KeyboardEvent): void => {
        this.capsLock = event.getModifierState('CapsLock')
        this.numLock = event.getModifierState('NumLock')
    }

    /** How long the tab's session has been connected, in milliseconds; null while it is not connected */
    connectedFor (tab: BaseTerminalTabComponent<any>): number | null {
        const state = this.stateFor(tab)
        if (!tab.session?.open) {
            state.openedAt = null
            return null
        }
        state.openedAt ??= Date.now()
        return Date.now() - state.openedAt
    }

    /** The plugin's config section */
    get tools (): SessionToolsConfig {
        return getSessionToolsConfig(this.config)
    }

    /** What the settings amount to for a tab's profile: global settings with per-profile overrides applied */
    settingsFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): EffectiveSettings {
        return resolveSettings(this.tools, tab.profile)
    }

    /** What the log settings of a profile amount to, global defaults and per-profile overrides merged */
    logSettingsFor (tab: BaseTerminalTabComponent<any>): EffectiveLogSettings {
        return this.settingsFor(tab).log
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
        // a viewer that followed the tab keeps showing the last file there was
        for (const viewer of this.allViewers()) {
            if (viewer.source === tab) {
                const last = viewer.shownFile ?? viewer.displayedFile
                viewer.source = null
                viewer.filePath = last
            }
        }
        const state = this.states.get(tab)
        if (state) {
            // first: whatever letting go of its session throws, the tab is not held any more
            this.states.delete(tab)
            this.disconnectSession(tab, state)
        }
        this.lettingGo([
            () => this.aiBridge.detachTab(tab),
            () => { this.composeBars.delete(tab) },
            () => { this.broadcastTabs.delete(tab) },
        ])
    }

    registerComposeBar (tab: BaseTerminalTabComponent<any>, bar: ComposeBarHandle): void {
        this.composeBars.set(tab, bar)
    }

    unregisterComposeBar (tab: BaseTerminalTabComponent<any>, bar: ComposeBarHandle): void {
        if (this.composeBars.get(tab) === bar) {
            this.composeBars.delete(tab)
        }
    }

    /** The switches a hotkey or the context menu may flip on a profile */
    readonly profileSwitches = {
        composeBar: { global: () => this.tools.compose.enabled },
        quickCommandBar: { global: () => this.tools.quickCommandBar.enabled },
        triggers: { global: () => this.tools.triggers.enabled },
        highlight: { global: () => this.tools.highlight.enabled },
        terminalTimestamp: { global: () => this.tools.timestamp.inTerminal },
        suggest: { global: () => this.tools.suggest.enabled },
    } as const

    /** Effective value of one of those switches for a tab */
    switchValue (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>, key: keyof SessionToolsService['profileSwitches']): boolean {
        return this.settingsFor(tab)[key]
    }

    /**
     * Turns one of the switches on or off for a tab by overriding the setting on its profile.
     * The override is saved when the profile is one the user keeps.
     */
    async setSwitchFor (tab: BaseTerminalTabComponent<any>, key: keyof SessionToolsService['profileSwitches'], enabled: boolean): Promise<void> {
        await this.overrideFor(tab, key, enabled !== this.profileSwitches[key].global() ? (enabled ? 'on' : 'off') : 'default')
    }

    composeBarEnabledFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        return this.switchValue(tab, 'composeBar')
    }

    quickCommandBarEnabledFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        return this.switchValue(tab, 'quickCommandBar')
    }

    quickCommandBarOverriddenFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        const override = getProfileSettings(tab.profile)?.quickCommandBar
        return override === 'on' || override === 'off'
    }

    setQuickCommandBarFor (tab: BaseTerminalTabComponent<any>, enabled: boolean): Promise<void> {
        return this.setSwitchFor(tab, 'quickCommandBar', enabled)
    }

    get quickCommandBarEnabled (): boolean {
        return this.tools.quickCommandBar.enabled
    }

    setQuickCommandBarEnabled (enabled: boolean): void {
        this.tools.quickCommandBar.enabled = enabled
        this.config.save()
    }

    toggleQuickCommandBar (): void {
        this.setQuickCommandBarEnabled(!this.quickCommandBarEnabled)
    }

    triggersEnabledFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        return this.switchValue(tab, 'triggers')
    }

    setTriggersFor (tab: BaseTerminalTabComponent<any>, enabled: boolean): Promise<void> {
        return this.setSwitchFor(tab, 'triggers', enabled)
    }

    /** The commands typed into terminals, newest first */
    commandHistory (): CommandHistory {
        const settings = this.tools.commandHistory
        return new CommandHistory(settings.persist ? this.persistentStorage : this.volatileStorage, COMMAND_HISTORY_KEY, settings.limit)
    }

    /** Lets the user pick a typed command to run again in the terminal they are working in */
    async showCommandHistory (): Promise<void> {
        const target = this.getFocusedTerminalTab()
        if (!target) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before running a command from the history')))
            return
        }
        const entries = this.commandHistory().entries()
        if (!entries.length) {
            this.notifications.notice(this.translate.instant(_('No commands in the history yet')))
            return
        }
        const entry = await this.selector.show<CommandEntry>(
            this.translate.instant(_('Command history')),
            entries.map((item, index) => ({
                name: item.command,
                description: `${formatTimestamp('YYYY-MM-DD HH:mm:ss', new Date(item.at))} · ${item.session}`,
                result: item,
                weight: index,
            })),
        ).catch(() => null)
        if (entry && target.session?.open) {
            target.sendInput(entry.command + '\r')
        }
    }

    /** The encoding a tab's session is recorded to use right now */
    encodingFor (tab: BaseTerminalTabComponent<any>): string {
        return this.states.get(tab)?.encoding?.currentEncoding ?? this.settingsFor(tab).encoding
    }

    /** Switches the encoding of a running session and keeps it on the profile, like the other per-session settings */
    async setEncodingFor (tab: BaseTerminalTabComponent<any>, encoding: string): Promise<void> {
        this.states.get(tab)?.encoding?.setEncoding(encoding)
        await this.overrideFor(tab, 'encoding', normalizeEncoding(encoding) === DEFAULT_ENCODING ? '' : normalizeEncoding(encoding))
    }

    /** Whether a profile decides about the compose bar itself, instead of following the global setting */
    composeBarOverriddenFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        const override = getProfileSettings(tab.profile)?.composeBar
        return override === 'on' || override === 'off'
    }

    setComposeBarFor (tab: BaseTerminalTabComponent<any>, enabled: boolean): Promise<void> {
        return this.setSwitchFor(tab, 'composeBar', enabled)
    }

    /** Changes one per-profile setting of this plugin and saves the profile when it is a saved one */
    private async overrideFor (tab: BaseTerminalTabComponent<any>, key: keyof SessionToolsProfileSettings, value: string): Promise<void> {
        const profile = tab.profile
        const settings: SessionToolsProfileSettings = { ...DEFAULT_PROFILE_SETTINGS, ...(getProfileSettings(profile) ?? {}) }
        setProfileSettings(profile, { ...settings, [key]: value })
        const stored = this.config.store.profiles.find((x: Profile) => x.id === profile.id)
        if (stored) {
            stored.extensions = JSON.parse(JSON.stringify(profile.extensions ?? null))
            // saving notifies the config listeners, which reconfigure the sessions
            await this.config.save()
        } else {
            // a profile that is not kept: pick the change up right here
            this.reconfigureProcessors()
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

    /** The quick commands offered for a tab's profile: the global ones and its own, ready to send */
    quickCommandsFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): QuickCommand[] {
        return this.settingsFor(tab).quickCommands
    }

    /** The name a quick command is listed under: its group sets it apart from like-named ones */
    quickCommandLabel (command: QuickCommand): string {
        return command.group?.trim() ? `${command.group.trim()} › ${command.name}` : command.name
    }

    /**
     * Sends a quick command to a terminal pane (or to broadcast / all tabs according to its scope).
     * `${name}` placeholders in the command are asked for once before sending; what was entered is remembered.
     */
    async sendQuickCommand (command: QuickCommand, target: BaseTerminalTabComponent<any>|null = this.getFocusedTerminalTab()): Promise<void> {
        if (!target) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before running a quick command')))
            return
        }
        const text = await this.resolveCommandPlaceholders(command.command)
        if (text === null) {
            return
        }
        const targets = this.targetsFor(command.scope ?? 'pane', target).filter(tab => tab.session?.open)
        if (!targets.length) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before running a quick command')))
            return
        }
        const lineByLine = !!command.lineByLine
        const payloads = quickCommandPayloads(text, command.addNewLine, lineByLine)
        if (!payloads.length) {
            return
        }
        const delays = quickCommandDelays(payloads, lineByLine, command.lineDelayMs, command.linePauses)
        this.deliverPayloads(targets, payloads, delays)
    }

    /** Opens or focuses the non-blocking floating/dockable quick commands panel */
    showQuickCommands (): void {
        this.quickCommandsRequested.next()
    }

    /** Whether command macro recording is active on a tab */
    isRecordingCommands (tab: BaseTerminalTabComponent<any>): boolean {
        return this.states.get(tab)?.macroRecorder?.active ?? false
    }

    /** Number of commands captured so far in a tab's active recording */
    recordedCommandCount (tab: BaseTerminalTabComponent<any>): number {
        return this.states.get(tab)?.macroRecorder?.count ?? 0
    }

    /** All terminal tabs currently recording commands */
    activeRecordingTabs (): { tab: BaseTerminalTabComponent<any>, count: number }[] {
        const active: { tab: BaseTerminalTabComponent<any>, count: number }[] = []
        for (const [tab, state] of this.states) {
            if (state.macroRecorder?.active) {
                active.push({ tab, count: state.macroRecorder.count })
            }
        }
        return active
    }

    /** Starts recording submitted commands on a terminal tab so they can be saved as a quick command */
    startCommandRecording (tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab()): boolean {
        if (!tab?.session?.open) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before recording commands')))
            return false
        }
        const state = this.stateFor(tab)
        state.macroRecorder ??= new MacroRecorder({
            readScreenLine: () => state.suggester?.currentLine(this.bufferScreenFor(tab)) ?? null,
            isPasswordPrompt: () => {
                if (!(tab.frontend instanceof XTermFrontend)) {
                    return false
                }
                const buf = tab.frontend.xterm.buffer.active
                const lineText = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? ''
                return isLikelyPasswordPrompt(lineText)
            },
            isAlternateScreen: () => tab.alternateScreenActive,
        })
        state.macroRecorder.start()
        this.commandRecordingChanged.next(tab)
        this.notifications.notice(this.translate.instant(_('Recording commands on "{name}"'), { name: tab.profile.name }))
        tab.frontend?.focus()
        return true
    }

    /** Stops command recording and opens the Save as Quick Command dialog with the captured lines */
    async stopCommandRecording (tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab()): Promise<QuickCommand | null> {
        let target = tab && this.isRecordingCommands(tab) ? tab : null
        if (!target) {
            const active = this.activeRecordingTabs()
            if (active.length === 1) {
                target = active[0].tab
            }
        }
        if (!target) {
            this.notifications.notice(this.translate.instant(_('Not currently recording commands')))
            return null
        }
        const state = this.states.get(target)
        const result = state?.macroRecorder?.stop()
        this.commandRecordingChanged.next(target)
        if (!result?.commands.length) {
            this.notifications.notice(this.translate.instant(_('No commands were recorded')))
            return null
        }
        return this.openSaveQuickCommand(target, {
            name: suggestedQuickCommandName(result.commands[0]),
            command: result.commandText,
            addNewLine: true,
            lineByLine: result.lineByLine,
            lineDelayMs: result.lineDelayMs,
            linePauses: result.pauses,
        })
    }

    /** Stops command recording and discards captured commands without opening the save dialog */
    discardCommandRecording (tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab()): void {
        const target = tab && this.isRecordingCommands(tab)
            ? tab
            : (this.activeRecordingTabs()[0]?.tab ?? null)
        if (!target) {
            return
        }
        this.states.get(target)?.macroRecorder?.discard()
        this.commandRecordingChanged.next(target)
        this.notifications.notice(this.translate.instant(_('Command recording discarded')))
    }

    /** Distinct quick command group names currently in use, for autocomplete in the edit modal */
    existingQuickCommandGroups (tab?: Pick<BaseTerminalTabComponent<any>, 'profile'> | null): string[] {
        const list = tab ? this.quickCommandsFor(tab) : this.quickCommands()
        const groups = new Set<string>()
        for (const item of list) {
            const group = item.group?.trim()
            if (group) {
                groups.add(group)
            }
        }
        return [...groups]
    }

    /** Whether a tab's profile is a user-saved profile that can hold per-profile quick commands */
    hasSavedProfile (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        return this.config.store.profiles.some((x: Profile) => x.id === tab.profile.id)
    }

    /** Best-effort text captured from a tab for "Save as quick command": selection, typed line, compose draft, or latest history */
    capturedCommandFor (tab: BaseTerminalTabComponent<any> | null): string {
        if (tab) {
            const selected = cleanCapturedCommand(tab.frontend?.getSelection() ?? '')
            if (selected) {
                return selected
            }
            const state = this.states.get(tab)
            const screenLine = state?.suggester?.currentLine(this.bufferScreenFor(tab))
            if (screenLine) {
                const cleaned = cleanCapturedCommand(screenLine)
                if (cleaned) {
                    return cleaned
                }
            }
            if (state && !state.recorder.dirty) {
                const pending = cleanCapturedCommand(state.recorder.current)
                if (pending) {
                    return pending
                }
            }
            const draft = cleanCapturedCommand(this.composeBars.get(tab)?.text ?? '')
            if (draft) {
                return draft
            }
        }
        const entries = this.commandHistory().entries()
        const match = tab ? entries.find(entry => entry.session === tab.profile.name) ?? entries.at(0) : entries.at(0)
        return match ? cleanCapturedCommand(match.command) : ''
    }

    /** Opens the quick command dialog pre-filled with a captured or provided command, and saves it on confirmation */
    async openSaveQuickCommand (
        tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab(),
        initial?: Partial<QuickCommand>,
    ): Promise<QuickCommand | null> {
        const initialCommand = initial?.command ?? this.capturedCommandFor(tab)
        const result = await askQuickCommand(this.ngbModal, {
            name: initial?.name ?? suggestedQuickCommandName(initialCommand),
            command: initialCommand,
            addNewLine: initial?.addNewLine !== false,
            group: initial?.group,
            lineByLine: initial?.lineByLine,
            lineDelayMs: initial?.lineDelayMs,
            linePauses: initial?.linePauses,
            scope: initial?.scope,
        }, {
            title: _('Save as quick command'),
            existingGroups: this.existingQuickCommandGroups(tab),
            allowDestination: !!tab,
            canSaveToProfile: !!tab && this.hasSavedProfile(tab),
            profileName: tab?.profile.name ?? '',
            destination: 'global',
        })
        if (!result) {
            return null
        }
        await this.addQuickCommand(result.command, result.destination === 'profile' ? tab : null)
        return result.command
    }

    /** Opens the dialog on a quick command as it is, and keeps what is confirmed where the command is kept */
    async editQuickCommand (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): Promise<boolean> {
        const place = this.locateQuickCommand(tab, command)
        if (!place) {
            return false
        }
        const result = await askQuickCommand(this.ngbModal, command, {
            title: _('Edit quick command'),
            existingGroups: this.existingQuickCommandGroups(tab),
        })
        return result ? this.updateQuickCommand(tab, command, result.command) : false
    }

    /** Where a quick command as it is listed for a session is kept, and at what place in its list */
    locateQuickCommand (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): QuickCommandPlace | null {
        return locateQuickCommand(this.tools.quickCommands, this.ownQuickCommandsOf(tab), command)
    }

    /** Changes a quick command where it is kept */
    async updateQuickCommand (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand, changes: Partial<QuickCommand>): Promise<boolean> {
        const place = this.locateQuickCommand(tab, command)
        if (!place) {
            return false
        }
        const list = this.quickCommandList(tab, place.owner)
        await this.writeQuickCommands(tab, place.owner, list.map((item, index) => (index === place.index ? { ...item, ...changes } : { ...item })))
        return true
    }

    /** Takes a quick command out of the list it is kept in */
    async deleteQuickCommand (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): Promise<boolean> {
        const place = this.locateQuickCommand(tab, command)
        if (!place) {
            return false
        }
        const list = this.quickCommandList(tab, place.owner)
        await this.writeQuickCommands(tab, place.owner, list.filter((_item, index) => index !== place.index).map(item => ({ ...item })))
        return true
    }

    /** Asks before taking a quick command out, as there is no way back from it */
    async deleteQuickCommandAsked (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): Promise<void> {
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Delete the quick command "{name}"?'), { name: command.name }),
            detail: quickCommandPreview(command.command, 120),
            buttons: [this.translate.instant(_('Delete')), this.translate.instant(_('Cancel'))],
            // the safe answer is the one given on Escape
            defaultId: 1,
            cancelId: 1,
        })
        if (answer.response === 0) {
            await this.deleteQuickCommand(tab, command)
        }
    }

    /**
     * Takes quick commands out of the lists they are kept in, each list being written once however
     * many come out of it. Tells how many were taken out.
     */
    async deleteQuickCommands (tab: BaseTerminalTabComponent<any> | null, commands: QuickCommand[]): Promise<number> {
        const own = this.ownQuickCommandsOf(tab)
        const { global, own: without, removed } = withoutQuickCommands(this.tools.quickCommands, own, commands)
        if (!removed) {
            return 0
        }
        if (global !== this.tools.quickCommands) {
            await this.writeQuickCommands(tab, 'global', global)
        }
        if (without !== own) {
            await this.writeQuickCommands(tab, 'profile', without)
        }
        return removed
    }

    /** Asks before taking quick commands out together, as there is no way back from it */
    async deleteQuickCommandsAsked (tab: BaseTerminalTabComponent<any> | null, commands: QuickCommand[]): Promise<number> {
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Delete {count} quick commands?'), { count: commands.length }),
            detail: commands.map(command => command.name).join(', '),
            buttons: [this.translate.instant(_('Delete')), this.translate.instant(_('Cancel'))],
            // the safe answer is the one given on Escape
            defaultId: 1,
            cancelId: 1,
        })
        return answer.response === 0 ? this.deleteQuickCommands(tab, commands) : 0
    }

    /** Moves a quick command `offset` places in its list, as far as the list allows */
    async moveQuickCommand (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand, offset: number): Promise<boolean> {
        const place = this.locateQuickCommand(tab, command)
        if (!place) {
            return false
        }
        const list = this.quickCommandList(tab, place.owner)
        const moved = moveAt(list, place.index, offset)
        if (moved === list) {
            return false
        }
        await this.writeQuickCommands(tab, place.owner, moved.map(item => ({ ...item })))
        return true
    }

    /** Shows the menu of a quick command where the pointer is */
    showQuickCommandMenu (event: MouseEvent, tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): void {
        event.preventDefault()
        this.platform.popupContextMenu(this.quickCommandMenuItems(tab, command), event)
    }

    /** The menu of one quick command as it is listed: to run it, edit it, move it, or delete it */
    quickCommandMenuItems (tab: BaseTerminalTabComponent<any> | null, command: QuickCommand): MenuItemOptions[] {
        const t = (text: string, params?: Record<string, unknown>) => this.translate.instant(text, params)
        const place = this.locateQuickCommand(tab, command)
        const length = place ? this.quickCommandList(tab, place.owner).length : 0
        const separator: MenuItemOptions = { type: 'separator' }
        return [
            { label: t(_('Run')), click: () => { void this.sendQuickCommand(command, tab) } },
            separator,
            { label: t(_('Edit…')), enabled: !!place, click: () => { void this.editQuickCommand(tab, command) } },
            {
                label: t(_('Move up')),
                enabled: !!place && place.index > 0,
                click: () => { void this.moveQuickCommand(tab, command, -1) },
            },
            {
                label: t(_('Move down')),
                enabled: !!place && place.index < length - 1,
                click: () => { void this.moveQuickCommand(tab, command, 1) },
            },
            separator,
            { label: t(_('Delete')), enabled: !!place, click: () => { void this.deleteQuickCommandAsked(tab, command) } },
        ]
    }

    /** The quick commands a profile keeps of its own */
    private ownQuickCommandsOf (tab: BaseTerminalTabComponent<any> | null): QuickCommand[] {
        return (tab && getProfileSettings(tab.profile)?.quickCommands) || []
    }

    private quickCommandList (tab: BaseTerminalTabComponent<any> | null, owner: QuickCommandOwner): QuickCommand[] {
        return owner === 'global' ? this.tools.quickCommands : this.ownQuickCommandsOf(tab)
    }

    /** Puts a list of quick commands where it is kept, and saves: with the settings, or on the profile */
    private async writeQuickCommands (
        tab: BaseTerminalTabComponent<any> | null,
        owner: QuickCommandOwner,
        list: QuickCommand[],
    ): Promise<void> {
        if (owner === 'global') {
            this.tools.quickCommands = list
            await this.config.save()
            return
        }
        if (!tab) {
            return
        }
        const current: SessionToolsProfileSettings = { ...DEFAULT_PROFILE_SETTINGS, ...(getProfileSettings(tab.profile) ?? {}) }
        setProfileSettings(tab.profile, { ...current, quickCommands: list })
        const stored = this.config.store.profiles.find((x: Profile) => x.id === tab.profile.id)
        if (stored) {
            stored.extensions = JSON.parse(JSON.stringify(tab.profile.extensions ?? null))
            await this.config.save()
        }
        // a profile that is not kept holds the change for this session only
    }

    /** Lets the user pick an entry from command history and save it as a quick command */
    async saveFromCommandHistory (tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab()): Promise<QuickCommand | null> {
        const entries = this.commandHistory().entries()
        if (!entries.length) {
            this.notifications.notice(this.translate.instant(_('No commands in history yet')))
            return null
        }
        const chosen = await this.selector.show<CommandEntry>(
            this.translate.instant(_('Save from command history')),
            entries.map((item, index) => ({
                name: item.command,
                description: `${formatTimestamp('YYYY-MM-DD HH:mm:ss', new Date(item.at))} · ${item.session}`,
                result: item,
                weight: index,
            })),
        ).catch(() => null)
        if (!chosen) {
            return null
        }
        return this.openSaveQuickCommand(tab, { command: chosen.command })
    }

    /** Persists a new quick command globally or onto a profile */
    async addQuickCommand (command: QuickCommand, profileTab: BaseTerminalTabComponent<any> | null = null): Promise<void> {
        if (profileTab && this.config.store.profiles.some((x: Profile) => x.id === profileTab.profile.id)) {
            await this.writeQuickCommands(profileTab, 'profile', [...this.ownQuickCommandsOf(profileTab), { ...command }])
        } else {
            await this.writeQuickCommands(profileTab, 'global', [...this.tools.quickCommands, { ...command }])
        }
        this.notifications.notice(this.translate.instant(_('Saved quick command "{name}"'), { name: command.name }))
    }

    /** Current running repeat-send state for a tab, or null when idle */
    repeatStateFor (tab: BaseTerminalTabComponent<any>): RepeatSendState | null {
        const state = this.states.get(tab)?.repeatSender?.state
        return state?.running ? state : null
    }

    /** All terminal tabs currently running a repeat-send timer */
    activeRepeatTabs (): { tab: BaseTerminalTabComponent<any>, state: RepeatSendState }[] {
        const active: { tab: BaseTerminalTabComponent<any>, state: RepeatSendState }[] = []
        for (const [tab, state] of this.states) {
            const repeat = state.repeatSender?.state
            if (repeat?.running) {
                active.push({ tab, state: repeat })
            }
        }
        return active
    }

    /** Activates and focuses a terminal tab (even inside a split tab) */
    focusTerminalTab (tab: BaseTerminalTabComponent<any>): void {
        const top = tab.parent instanceof SplitTabComponent ? tab.parent : tab
        this.app.selectTab(top)
        if (tab.parent instanceof SplitTabComponent) {
            tab.parent.focus(tab)
        }
    }

    /** Opens the repeat-send configuration dialog for one terminal tab and starts it on confirmation */
    async openRepeatSend (tab: BaseTerminalTabComponent<any> | null = this.getFocusedTerminalTab()): Promise<boolean> {
        if (!tab?.session?.open) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before starting repeated send')))
            return false
        }
        const modal = this.ngbModal.open(RepeatSendModalComponent, { scrollable: true })
        const instance = modal.componentInstance as RepeatSendModalComponent
        instance.sessionName = tab.profile.name
        instance.quickCommands = this.quickCommandsFor(tab)
        instance.initialText = cleanCapturedCommand(tab.frontend?.getSelection() ?? '')

        const result: RepeatSendModalResult | null = await modal.result.catch(() => null)
        if (!result) {
            return false
        }
        const text = await this.resolveCommandPlaceholders(result.text)
        if (text === null) {
            return false
        }
        return this.startRepeatSend(tab, { ...result, text })
    }

    /** Starts a per-session repeated send timer on a single tab; replaces any existing one on that tab */
    startRepeatSend (tab: BaseTerminalTabComponent<any>, config: RepeatSendConfig): boolean {
        if (!tab.session?.open) {
            this.notifications.notice(this.translate.instant(_('Open a terminal before starting repeated send')))
            return false
        }
        const state = this.stateFor(tab)
        if (state.repeatSender) {
            const prev = state.repeatSender
            state.repeatSender = null
            prev.stop('manual')
        }
        const sender = new RepeatSender(config, {
            isOpen: () => !!tab.session?.open,
            isAlternateScreen: () => tab.alternateScreenActive,
            lastOutputAt: () => state.middleware?.lastOutputAt ?? 0,
            send: payload => this.sendWithoutRecording(tab, state, payload),
            now: () => Date.now(),
            setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
            clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
            onStateChange: snapshot => {
                if (!snapshot.running && state.repeatSender === sender) {
                    state.repeatSender = null
                    this.notifyRepeatEnded(tab, snapshot.stopReason)
                }
            },
        })
        state.repeatSender = sender
        sender.start()
        return sender.state.running || sender.state.stopReason === 'completed'
    }

    /** Stops the repeated send timer running on a tab, if any */
    stopRepeatSend (tab: BaseTerminalTabComponent<any>, reason: RepeatStopReason = 'manual'): void {
        const state = this.states.get(tab)
        const sender = state?.repeatSender
        if (!state || !sender) {
            return
        }
        state.repeatSender = null
        sender.stop(reason)
        this.notifyRepeatEnded(tab, reason)
    }

    private notifyRepeatEnded (tab: BaseTerminalTabComponent<any>, reason: RepeatStopReason | null): void {
        if (reason === 'disconnected') {
            this.notifications.notice(this.translate.instant(_('Repeated send stopped because "{name}" disconnected'), { name: tab.profile.name }))
        } else if (reason === 'completed') {
            this.notifications.notice(this.translate.instant(_('Repeated send finished on "{name}"'), { name: tab.profile.name }))
        } else if (reason === 'manual') {
            this.notifications.notice(this.translate.instant(_('Stopped repeated send on "{name}"'), { name: tab.profile.name }))
        }
    }

    private sendWithoutRecording (tab: BaseTerminalTabComponent<any>, state: TabState, payload: string): void {
        state.suppressRecording++
        try {
            tab.sendInput(payload)
        } finally {
            state.suppressRecording--
        }
    }

    private deliverPayloads (targets: BaseTerminalTabComponent<any>[], payloads: string[], delays: number[]): void {
        for (const target of targets) {
            const state = this.stateFor(target)
            payloads.forEach((payload, index) => {
                const delay = delays[index] ?? 0
                if (delay > 0) {
                    const timer = setTimeout(() => {
                        state.pendingSendTimers.delete(timer)
                        if (target.session?.open) {
                            target.sendInput(payload)
                        }
                    }, delay)
                    state.pendingSendTimers.add(timer)
                } else if (target.session?.open) {
                    target.sendInput(payload)
                }
            })
        }
    }

    private clearPendingSendTimers (state: TabState): void {
        for (const timer of state.pendingSendTimers) {
            clearTimeout(timer)
        }
        state.pendingSendTimers.clear()
    }

    /** Resolves `${name}` / `${name:default}` placeholders once; returns null if the user cancels */
    private async resolveCommandPlaceholders (text: string): Promise<string | null> {
        const placeholders = findPlaceholders(text)
        if (!placeholders.length) {
            return text
        }
        const values = this.rememberedInputs()
        const toRemember: { name: string }[] = []
        for (const placeholder of placeholders) {
            if (values.has(placeholder.name)) {
                continue
            }
            const answer = await this.askForPlaceholder(placeholder)
            if (answer === null) {
                return null
            }
            values.set(placeholder.name, answer.value)
            if (answer.remember) {
                toRemember.push(placeholder)
            }
        }
        if (toRemember.length) {
            this.rememberInputs(toRemember, values)
        }
        return fillPlaceholders(text, Object.fromEntries(values))
    }

    /** Asks for a placeholder's value with a dialog; null when the dialog is dismissed */
    private async askForPlaceholder (placeholder: { name: string; fallback: string | null }): Promise<PlaceholderModalResult | null> {
        const remembered = this.rememberedInputs().get(placeholder.name)
        const modal = this.ngbModal.open(PlaceholderModalComponent)
        const instance = modal.componentInstance as PlaceholderModalComponent
        instance.prompt = this.translate.instant(_('Value for {name}'), { name: placeholder.name })
        instance.value = remembered ?? placeholder.fallback ?? ''
        instance.remember = true
        const result: PlaceholderModalResult | null = await modal.result.catch(() => null)
        return result ? { value: String(result.value), remember: result.remember } : null
    }

    /** How many quick command placeholder values are currently remembered */
    rememberedInputCount (): number {
        return this.rememberedInputs().size
    }

    /** Clears all remembered quick command placeholder values so they are asked again */
    clearRememberedInputs (): void {
        this.persistentStorage.remove(QUICK_INPUTS_KEY)
    }

    /** What was entered for placeholders so far, by name */
    private rememberedInputs (): Map<string, string> {
        const stored = new Map<string, string>()
        try {
            const parsed = JSON.parse(this.persistentStorage.get(QUICK_INPUTS_KEY) ?? '{}')
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                for (const [name, value] of Object.entries(parsed)) {
                    if (typeof value === 'string') {
                        stored.set(name, value)
                    }
                }
            }
        } catch {
            // unreadable: start over
        }
        return stored
    }

    private rememberInputs (placeholders: { name: string }[], values: Map<string, string>): void {
        const stored = this.rememberedInputs()
        for (const placeholder of placeholders) {
            const value = values.get(placeholder.name)
            if (value) {
                stored.set(placeholder.name, value)
            } else {
                stored.delete(placeholder.name)
            }
        }
        this.persistentStorage.set(QUICK_INPUTS_KEY, JSON.stringify(Object.fromEntries(stored)))
    }

    isLogging (tab: BaseTerminalTabComponent<any>): boolean {
        return this.states.get(tab)?.middleware?.logging ?? false
    }

    /** Where the compose bar sends to; kept across restarts */
    get sendScope (): ComposeSendScope {
        return this.tools.compose.sendScope
    }

    setSendScope (scope: ComposeSendScope): void {
        this.tools.compose.sendScope = scope
        this.config.save()
    }

    /** The tabs a compose bar sends to for a scope: the pane itself, every tab, or the broadcast sessions */
    targetsFor (scope: ComposeSendScope, tab: BaseTerminalTabComponent<any>): BaseTerminalTabComponent<any>[] {
        if (scope === 'pane') {
            return [tab]
        }
        if (scope === 'all') {
            return this.allTerminalTabs()
        }
        const sessions = this.broadcastSessions()
        return sessions.length ? sessions : [tab]
    }

    /** Sends a compose bar text to the given tabs, line by line with pauses when that is configured */
    sendComposed (text: string, targets: BaseTerminalTabComponent<any>[]): void {
        const settings = this.tools.compose
        const payloads = composePayloads(text, settings.lineByLine)
        const delays = composeDelays(payloads, settings.lineByLine, settings.lineDelayMs)
        const deliver = (payload: string) => {
            for (const target of targets) {
                if (target.session?.open) {
                    target.sendInput(payload)
                }
            }
        }
        payloads.forEach((payload, index) => {
            if (delays[index] > 0) {
                setTimeout(() => deliver(payload), delays[index])
            } else {
                deliver(payload)
            }
        })
    }

    /** Whether the tab belongs to the broadcast sessions, which follow by their profile */
    isBroadcastTab (tab: BaseTerminalTabComponent<any>): boolean {
        return this.broadcastTabs.has(tab) || this.broadcastProfileIds().includes(tab.profile.id)
    }

    /** Adds the tab's session to the broadcast sessions, or removes it */
    toggleBroadcastTab (tab: BaseTerminalTabComponent<any>): void {
        const ids = this.broadcastProfileIds().filter(id => id !== tab.profile.id)
        if (this.isBroadcastTab(tab)) {
            this.broadcastTabs.delete(tab)
        } else {
            this.broadcastTabs.add(tab)
            ids.push(tab.profile.id)
        }
        this.saveBroadcastProfileIds(ids)
        this.broadcastChanged.next()
    }

    /** The broadcast sessions that are open right now */
    broadcastSessions (): BaseTerminalTabComponent<any>[] {
        return this.allTerminalTabs().filter(tab => this.isBroadcastTab(tab))
    }

    /** Broadcasts what is typed in the tab to the broadcast sessions, like Tabby's own "focus all tabs" */
    startBroadcastInput (tab: BaseTerminalTabComponent<any>): void {
        const sessions = this.broadcastSessions()
        if (!sessions.length) {
            this.notifications.notice(this.translate.instant(_('No broadcast sessions yet. Add sessions from their right-click menu.')))
            return
        }
        this.multifocus.focusTabs(tab, sessions)
    }

    private broadcastProfileIds (): string[] {
        try {
            const parsed = JSON.parse(window.localStorage.getItem(BROADCAST_PROFILES_KEY) ?? '[]')
            return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : []
        } catch {
            return []
        }
    }

    private saveBroadcastProfileIds (ids: string[]): void {
        window.localStorage.setItem(BROADCAST_PROFILES_KEY, JSON.stringify(ids))
    }

    private allTerminalTabs (): BaseTerminalTabComponent<any>[] {
        return this.app.tabs.flatMap(tab => (tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]))
            .filter((tab): tab is BaseTerminalTabComponent<any> => tab instanceof BaseTerminalTabComponent)
    }

    /** Path of the log file currently written for the tab, if any */
    getLogFilePath (tab: BaseTerminalTabComponent<any>): string | null {
        return this.states.get(tab)?.middleware?.logFilePath ?? null
    }

    /** Starts recording the tab's session and keeps recording across reconnects */
    startLogging (tab: BaseTerminalTabComponent<any>): void {
        const state = this.stateFor(tab)
        state.manualOverride = 'on'
        // started by hand, so not paused: neither a pause from before a reconnect nor one on a recording that is running
        state.loggingPaused = false
        if (state.middleware?.loggingPaused) {
            state.middleware.resumeLogging()
            this.loggingChanged.next(tab)
        }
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

    isLoggingPaused (tab: BaseTerminalTabComponent<any>): boolean {
        return this.states.get(tab)?.middleware?.loggingPaused ?? false
    }

    /** Leaves output and input out of the tab's log until resumeLogging(). The pause outlasts a reconnect */
    pauseLogging (tab: BaseTerminalTabComponent<any>): void {
        const state = this.states.get(tab)
        const middleware = state?.middleware
        if (!state || !middleware?.logging || middleware.loggingPaused) {
            return
        }
        state.loggingPaused = true
        middleware.pauseLogging()
        this.loggingChanged.next(tab)
        this.notifications.notice(this.translate.instant(_('Session log paused')))
    }

    /** Ends a pause started with pauseLogging() */
    resumeLogging (tab: BaseTerminalTabComponent<any>): void {
        const state = this.states.get(tab)
        const middleware = state?.middleware
        if (!state || !middleware?.loggingPaused) {
            return
        }
        state.loggingPaused = false
        middleware.resumeLogging()
        this.loggingChanged.next(tab)
        this.notifications.notice(this.translate.instant(_('Session log resumed')))
    }

    toggleLoggingPaused (tab: BaseTerminalTabComponent<any>): void {
        if (this.isLoggingPaused(tab)) {
            this.resumeLogging(tab)
        } else {
            this.pauseLogging(tab)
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

    /**
     * Removes the logs older than the retention setting keeps, in the directory of the logs.
     * The files loggers are writing now stay, however old they look. Says what went and what would
     * not; nothing is removed while the setting says 0 days.
     */
    async pruneLogs (): Promise<PruneLogsResult> {
        const settings = this.tools.log
        const open = [...this.states.values()]
            .map(state => state.middleware?.logFilePath)
            .filter((file): file is string => !!file)
        const result = await pruneLogs({ directory: resolveLogDirectory(settings.directory), days: settings.retentionDays, open })
        if (result.removed.length || result.errors.length) {
            this.logger.info(`Logs older than ${settings.retentionDays} days: ${result.removed.length} removed, ${result.errors.length} would not go`)
        }
        return result
    }

    /** Looks for such logs once the app is up, and each day for as long as it goes on */
    private scheduleLogPruning (): void {
        const look = () => {
            this.pruneLogs().catch(error => this.logger.warn('The old logs could not be removed', error))
        }
        // said whenever it is asked, after the app came up as before it
        this.app.ready$.pipe(first()).subscribe(() => {
            look()
            // for as long as the app goes on: the service is not ended before it
            setInterval(look, LOG_PRUNE_INTERVAL_MS)
        })
    }

    /** Opens the file the tab's session is being recorded to in its default program */
    openCurrentLog (tab: BaseTerminalTabComponent<any>): void {
        const file = this.getLogFilePath(tab)
        if (!file) {
            this.notifications.notice(this.translate.instant(_('This session is not being recorded')))
            return
        }
        this.platform.openPath(file)
    }

    /** Puts the path of the file the tab's session is being recorded to on the clipboard */
    copyLogFilePath (tab: BaseTerminalTabComponent<any>): void {
        const file = this.getLogFilePath(tab)
        if (!file) {
            this.notifications.notice(this.translate.instant(_('This session is not being recorded')))
            return
        }
        this.platform.setClipboard({ text: file })
        this.notifications.notice(this.translate.instant(_('Log path copied: {file}'), { file }))
    }

    /** Shows the tab's session log in a viewer tab, following what is appended to it */
    viewLog (tab: BaseTerminalTabComponent<any>): void {
        if (!this.getLogFilePath(tab)) {
            this.notifications.notice(this.translate.instant(_('This session is not being recorded')))
            return
        }
        const existing = this.findViewer(viewer => viewer.source === tab)
        if (existing) {
            this.app.selectTab(existing)
            return
        }
        this.app.openNewTabRaw({ type: LogViewerTabComponent, inputs: { source: tab } })
    }

    /** Shows a log file in a viewer tab */
    viewLogFile (filePath: string): void {
        const existing = this.findViewer(viewer => viewer.filePath === filePath)
        if (existing) {
            this.app.selectTab(existing)
            return
        }
        this.app.openNewTabRaw({ type: LogViewerTabComponent, inputs: { filePath } })
    }

    private findViewer (predicate: (viewer: LogViewerTabComponent) => boolean): LogViewerTabComponent|null {
        return this.allViewers().find(predicate) ?? null
    }

    private allViewers (): LogViewerTabComponent[] {
        const all = this.app.tabs.flatMap(tab => (tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]))
        return all.filter((tab): tab is LogViewerTabComponent => tab instanceof LogViewerTabComponent)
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
            state = {
                middleware: null,
                encoding: null,
                openedAt: null,
                recorder: new CommandRecorder(),
                macroRecorder: null,
                inputSubscription: null,
                sessionClosedSubscription: null,
                pendingSendTimers: new Set(),
                repeatSender: null,
                triggerEngine: null,
                triggerUnsubscribe: null,
                suppressRecording: 0,
                manualOverride: null,
                loggingPaused: false,
                errorReported: false,
                suggester: null,
                suggesterSubscriptions: [],
                suggestRestTimer: null,
                suggestLastChange: 0,
                suggestRefreshQueued: false,
            }
            this.states.set(tab, state)
        }
        return state
    }

    private connectSession (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        this.disconnectSession(tab, state)
        const session: BaseSession|null = tab.session
        if (!session) {
            return
        }

        const middleware = new SessionToolsMiddleware()
        state.middleware = middleware
        session.middleware.push(middleware)
        // in front of the UTF-8 splitter, so that it only sees whole UTF-8 sequences; without one, in front of our own middleware
        const encoding = new EncodingMiddleware(this.settingsFor(tab).encoding)
        state.encoding = encoding
        const splitter = session.middleware.middlewares.find(item => item instanceof UTF8SplitterMiddleware)
        session.middleware.insertBefore(splitter ?? middleware, encoding)
        middleware.configureProcessor(this.processorOptions(tab))
        state.inputSubscription = session.middleware.outputToSession$.subscribe(data => {
            // read on every keystroke so the setting applies without reconnecting
            if (this.logSettingsFor(tab).logInput) {
                middleware.writeInput(data)
            }
            if (state.suppressRecording > 0) {
                return
            }
            const typed = data.toString('utf8')
            const line = state.recorder.feed(typed)
            if (state.macroRecorder?.feed(typed).length) {
                this.commandRecordingChanged.next(tab)
            }
            state.suggester?.typed(typed)
            if (line && this.tools.commandHistory.enabled) {
                this.commandHistory().add({ command: line, at: Date.now(), session: tab.profile.name })
            }
        })
        state.sessionClosedSubscription = session.closed$.subscribe(() => {
            this.clearPendingSendTimers(state)
            this.stopRepeatSend(tab, 'disconnected')
            this.aiBridge.detachSession(tab)
        })
        this.aiBridge.attachSession(tab, middleware, {
            sendWithoutRecording: payload => this.sendWithoutRecording(tab, state, payload),
            isFocused: () => this.getFocusedTerminalTab() === tab,
        })
        this.configureTriggersFor(tab, state, true)
        this.startSuggesting(tab, state)

        if (state.manualOverride ? state.manualOverride === 'on' : this.logSettingsFor(tab).autoStart) {
            this.startLoggingInState(tab, state)
        }
    }

    private disconnectSession (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        // what is held is let go of here, before anything acts on it: a step that throws keeps nothing
        const input = state.inputSubscription
        state.inputSubscription = null
        const closed = state.sessionClosedSubscription
        state.sessionClosedSubscription = null
        const middleware = state.middleware
        state.middleware = null
        const encoding = state.encoding
        state.encoding = null
        this.lettingGo([
            () => input?.unsubscribe(),
            () => closed?.unsubscribe(),
            () => this.clearPendingSendTimers(state),
            () => {
                if (state.repeatSender) {
                    this.stopRepeatSend(tab, 'disconnected')
                }
            },
            () => this.aiBridge.detachSession(tab),
            () => state.triggerUnsubscribe?.(),
            () => this.stopSuggesting(state),
            // also closes the log file, in case the session was not destroyed
            () => middleware?.close(),
            () => encoding?.close(),
        ])
        state.triggerUnsubscribe = null
        state.triggerEngine = null
    }

    /**
     * Runs each step, whatever the ones before did. This is what lets go of a session or a tab: a
     * step that throws is logged and goes on no further, and the rest run all the same. Were they
     * not to, the tab would stay in the tables, with its terminal and all it held, for as long as
     * the app runs.
     */
    private lettingGo (steps: (() => void)[]): void {
        for (const step of steps) {
            try {
                step()
            } catch (e) {
                this.logger.warn('Letting go of a tab, one step could not be done', e)
            }
        }
    }

    /** Per-line processing of a session's output: on-screen timestamps and keyword highlighting, as configured */
    private processorOptions (tab: BaseTerminalTabComponent<any>): LineProcessorOptions|null {
        const tools = this.tools
        const settings = this.settingsFor(tab)
        const rules = settings.highlight ? compileHighlightRules(tools.highlight.rules) : []
        const stampLines = settings.terminalTimestamp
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
            state.encoding?.setEncoding(this.settingsFor(tab).encoding)
            this.configureTriggersFor(tab, state, false)
            // the suggestions may have been switched on or off
            state.suggester?.refresh()
        }
    }

    /** Attaches or updates the passive output trigger engine on a tab's middleware */
    private configureTriggersFor (tab: BaseTerminalTabComponent<any>, state: TabState, resetState: boolean): void {
        const middleware = state.middleware
        const active = !!middleware && this.settingsFor(tab).triggers && this.tools.triggers.rules.some(triggerRuleActive)
        if (!active) {
            state.triggerUnsubscribe?.()
            state.triggerUnsubscribe = null
            state.triggerEngine = null
            return
        }
        if (!state.triggerEngine) {
            state.triggerEngine = new TriggerEngine(this.tools.triggers.rules)
        } else {
            state.triggerEngine.setRules(this.tools.triggers.rules)
            if (resetState) {
                state.triggerEngine.reset()
            }
        }
        if (!state.triggerUnsubscribe) {
            state.triggerUnsubscribe = middleware.addOutputListener(data => {
                const hits = state.triggerEngine?.feed(data) ?? []
                for (const hit of hits) {
                    if (hit.rule.action === 'notify') {
                        this.notifications.notice(hit.payload)
                    } else if (!tab.alternateScreenActive && tab.session?.open) {
                        const timer = setTimeout(() => {
                            state.pendingSendTimers.delete(timer)
                            if (!tab.alternateScreenActive && tab.session?.open) {
                                this.sendWithoutRecording(tab, state, hit.payload)
                            }
                        }, 20)
                        state.pendingSendTimers.add(timer)
                    }
                }
            })
        }
    }

    /** Has the tab's terminal suggest the rest of a command from the history as it is typed */
    private startSuggesting (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        this.stopSuggesting(state)
        if (!(tab.frontend instanceof XTermFrontend)) {
            return
        }
        const frontend = tab.frontend
        const host: SuggesterHost = {
            screen: () => this.screenFor(tab, frontend),
            show: (text, accept) => frontend.setSuggestion(text === null ? null : { text, accept }),
            send: text => tab.sendInput(text),
            history: () => this.commandHistory().entries(),
            session: () => tab.profile.name,
            minLength: () => Math.max(1, this.tools.suggest.minLength),
            tracker: () => ({ pending: state.recorder.current, dirty: state.recorder.dirty }),
            rest: callback => {
                if (state.suggestRestTimer) {
                    // one is on its way already, and looks when it fires whether the output has come to rest
                    return
                }
                const whenRested = () => {
                    state.suggestRestTimer = null
                    const since = Date.now() - state.suggestLastChange
                    if (since < SUGGEST_REST_MS) {
                        state.suggestRestTimer = setTimeout(whenRested, SUGGEST_REST_MS - since)
                        return
                    }
                    callback()
                }
                state.suggestRestTimer = setTimeout(whenRested, SUGGEST_REST_MS)
            },
        }
        const suggester = new CommandSuggester(host)
        state.suggester = suggester
        // Everything that may have moved the cursor or changed the line has the screen looked at
        // anew, once all it changed has changed: at the end of what is going on.
        const refresh = () => {
            state.suggestLastChange = Date.now()
            if (state.suggestRefreshQueued) {
                return
            }
            state.suggestRefreshQueued = true
            queueMicrotask(() => {
                state.suggestRefreshQueued = false
                suggester.refresh()
            })
        }
        const xterm = frontend.xterm
        const subscriptions: Subscription[] = []
        // xterm's own listeners dispose rather than unsubscribe
        const listen = (disposable: { dispose: () => void }) => subscriptions.push(new Subscription(() => disposable.dispose()))
        listen(xterm.onWriteParsed(refresh))
        listen(xterm.onCursorMove(refresh))
        listen(xterm.onScroll(refresh))
        listen(xterm.onResize(refresh))
        listen(xterm.onSelectionChange(refresh))
        listen(xterm.buffer.onBufferChange(refresh))
        subscriptions.push(tab.focused$.subscribe(refresh))
        subscriptions.push(tab.blurred$.subscribe(refresh))
        subscriptions.push(tab.visibility$.subscribe(refresh))
        subscriptions.push(fromEvent(window, 'blur').subscribe(refresh))
        subscriptions.push(fromEvent(window, 'focus').subscribe(refresh))
        // the compose bar and the find dialog take the focus out of the terminal and give it back
        if (xterm.textarea) {
            subscriptions.push(fromEvent(xterm.textarea, 'focus').subscribe(refresh))
            subscriptions.push(fromEvent(xterm.textarea, 'blur').subscribe(refresh))
        }
        state.suggesterSubscriptions = subscriptions
        refresh()
    }

    private stopSuggesting (state: TabState): void {
        if (state.suggestRestTimer) {
            clearTimeout(state.suggestRestTimer)
            state.suggestRestTimer = null
        }
        for (const subscription of state.suggesterSubscriptions) {
            subscription.unsubscribe()
        }
        state.suggesterSubscriptions = []
        // let go of here, before it is disposed: the suggester holds the terminal it reads
        const suggester = state.suggester
        state.suggester = null
        suggester?.dispose()
    }

    /** Whether suggestions are on for the tab, which takes the command history too */
    private suggestionsOnFor (tab: Pick<BaseTerminalTabComponent<any>, 'profile'>): boolean {
        return this.settingsFor(tab).suggest && this.tools.commandHistory.enabled
    }

    /** The part of the tab's terminal a suggestion is read from; null when none is to be shown: the terminal has no focus, shows a selection or an alternate screen, or the session is gone */
    private screenFor (tab: BaseTerminalTabComponent<any>, frontend: XTermFrontend): Screen | null {
        const xterm = frontend.xterm
        if (
            !this.suggestionsOnFor(tab) || !tab.session?.open || !tab.hasFocus || !document.hasFocus() ||
            tab.alternateScreenActive || xterm.hasSelection() || !xterm.element?.contains(document.activeElement)
        ) {
            return null
        }
        const buffer = xterm.buffer.active
        return {
            cursorX: buffer.cursorX,
            cursorRow: buffer.baseY + buffer.cursorY,
            cols: xterm.cols,
            getLine: row => buffer.getLine(row),
        }
    }

    /** Active buffer view without focus/selection guards, for on-demand reads such as saving the current line */
    private bufferScreenFor (tab: BaseTerminalTabComponent<any>): Screen | null {
        if (!(tab.frontend instanceof XTermFrontend) || !tab.session?.open || tab.alternateScreenActive) {
            return null
        }
        const xterm = tab.frontend.xterm
        const buffer = xterm.buffer.active
        return {
            cursorX: buffer.cursorX,
            cursorRow: buffer.baseY + buffer.cursorY,
            cols: xterm.cols,
            getLine: row => buffer.getLine(row),
        }
    }

    private startLoggingInState (tab: BaseTerminalTabComponent<any>, state: TabState): void {
        const middleware = state.middleware
        if (!middleware || middleware.logging) {
            return
        }
        const settings = this.logSettingsFor(tab)
        const tools = this.tools
        const context = logFileNameContextFromProfile(tab.profile)
        const buildForDate = (date: Date) => buildLogFilePath(settings.directory, settings.fileNamePattern, { ...context, date })
        let filePath = buildForDate(context.date)
        if (settings.rotation === 'session' && !patternVariesByTime(settings.fileNamePattern, settings.directory, context)) {
            // the name does not change by itself: tell connections apart by their start time
            filePath = suffixedLogFilePath(filePath, formatTimestamp('HHmmss', context.date))
        }
        const rotation = settings.rotation === 'daily' || settings.rotation === 'size' ? settings.rotation : null
        const logger = middleware.startLogging({
            filePath,
            onExistingFile: settings.onExistingFile,
            linePrefix: settings.lineTimestamp ? () => `[${formatTimestamp(tools.timestamp.format)}]` : undefined,
            sessionDescription: `${tab.profile.type}: ${tab.profile.name}`,
            rotation: rotation === 'daily' ? { type: 'daily' } : (rotation === 'size' ? { type: 'size', maxBytes: settings.maxBytes } : undefined),
            nextFilePath: rotation ? (_current, roll, now) => rotatedLogFilePath(rotation, roll, now, filePath, buildForDate) : undefined,
            onRolled: (previous, next) => {
                this.logger.info(`Log of ${tab.profile.name} continued from ${previous} in ${next}`)
                // the file being written changed: viewers and menus follow along
                this.loggingChanged.next(tab)
            },
            onError: error => this.reportLoggingError(tab, state, error),
        })
        if (!logger.active) {
            this.reportLoggingError(tab, state, logger.error)
            return
        }
        state.errorReported = false
        // a pause asked for before the session reconnected still applies
        if (state.loggingPaused) {
            logger.pause()
        }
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
            case 'session-tools.toggle-log-pause': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.toggleLoggingPaused(tab)
                }
                break
            }
            case 'session-tools.toggle-compose-bar': {
                // like the context menu: decide for the focused tab's profile
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.setComposeBarFor(tab, !this.composeBarEnabledFor(tab)).catch(() => null)
                } else {
                    this.toggleComposeBar()
                }
                break
            }
            case 'session-tools.toggle-quick-command-bar': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.setQuickCommandBarFor(tab, !this.quickCommandBarEnabledFor(tab)).catch(() => null)
                } else {
                    this.toggleQuickCommandBar()
                }
                break
            }
            case 'session-tools.toggle-highlight':
            case 'session-tools.toggle-timestamp': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    const key = hotkey === 'session-tools.toggle-highlight' ? 'highlight' : 'terminalTimestamp'
                    this.setSwitchFor(tab, key, !this.switchValue(tab, key)).catch(() => null)
                }
                break
            }
            case 'session-tools.view-current-log': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.viewLog(tab)
                }
                break
            }
            case 'session-tools.open-log-folder': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.openLogFolder(tab)
                }
                break
            }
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
            case 'session-tools.save-quick-command':
                this.openSaveQuickCommand(this.getFocusedTerminalTab()).catch(() => null)
                break
            case 'session-tools.toggle-command-recording': {
                const tab = this.getFocusedTerminalTab()
                if (tab && this.isRecordingCommands(tab)) {
                    this.stopCommandRecording(tab).catch(() => null)
                } else if (tab) {
                    this.startCommandRecording(tab)
                }
                break
            }
            case 'session-tools.repeat-send': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    if (this.repeatStateFor(tab)) {
                        this.stopRepeatSend(tab)
                    } else {
                        this.openRepeatSend(tab).catch(() => null)
                    }
                }
                break
            }
            case 'session-tools.command-history':
                this.showCommandHistory().catch(() => null)
                break
            case 'session-tools.focus-broadcast-tabs': {
                const tab = this.getFocusedTerminalTab()
                if (tab) {
                    this.startBroadcastInput(tab)
                }
                break
            }
        }
    }
}
