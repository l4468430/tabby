/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, HostBinding, OnDestroy } from '@angular/core'
import { Subscription } from 'rxjs'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, ConfigService, NotificationsService, PlatformService, PromptModalComponent, TranslateService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'

import { getSessionToolsConfig, type ComposeSendScope, type HighlightRule, type QuickCommand, type SessionToolsConfig, type TriggerRule } from '../api'
import { ComposeHistoryService } from '../compose/composeHistory.service'
import { HotkeyPresetModalComponent } from '../hotkeyPresetModal.component'
import { hasPresetBackup, undoPreset } from '../hotkeyPreset'
import { buildLogFilePath, expandLogFileNamePart, LogFileNameContext } from '../logging/logFileName'
import { expandPercentDateTokens, formatTimestamp } from '../logging/timestamp'
import { DEFAULT_QUICK_LINE_DELAY_MS, isMultiLineCommand, normalizeQuickCommand, pausesFit } from '../quick/quickSend'
import { askQuickCommand } from '../quick/quickCommandEditor'
import { moveAt } from '../quick/quickCommandList'
import { patternProblem, type PatternOptions } from '../patternCheck'
import { DEFAULT_TRIGGER_COOLDOWN_MS, normalizeTriggerRule, triggerRuleEnabled } from '../triggers/triggerEngine'
import { AiAuditEntry, AiBridgeService } from '../ai/aiBridge.service'
import { SessionToolsService } from '../sessionTools.service'
import { downloadJson, uploadJson } from './jsonTransfer'
import { applySettings } from './applySettings'

const RED = '#ff5252'

function newRule (): HighlightRule {
    return {
        enabled: true,
        pattern: '',
        isRegex: false,
        caseSensitive: false,
        foreground: RED,
        background: null,
        bold: true,
    }
}

/** Session types the "start recording automatically" option knows about */
const KNOWN_SESSION_TYPES = ['ssh', 'serial', 'telnet', 'local']

const SAMPLE_CONTEXT: LogFileNameContext = {
    name: 'My server',
    type: 'ssh',
    host: '10.0.0.1',
    user: 'root',
    port: '22',
    // with milliseconds: what a name's {millisecond} gives for it is not a row of zeros
    date: new Date(2026, 10, 29, 9, 30, 5, 123),
}

/** What is the matter with a rule's pattern, as the page says it under the rule */
interface RuleProblem {
    kind: 'error' | 'warning'
    message: string
}

/** A variable or token offered under an input: clicked, it is put where the caret is, and its tip says what it gives */
interface Insertable {
    text: string
    tip: string
}

/** @hidden */
@Component({
    templateUrl: './sessionToolsSettingsTab.component.pug',
})
export class SessionToolsSettingsTabComponent implements OnDestroy {
    @HostBinding('class.content-box') true = true
    cfg: SessionToolsConfig

    /** Which session types start recording automatically, by type */
    autoStartTypes: Record<string, boolean> = {}

    /** For each rule of the highlight rules, what is the matter with its pattern as written, or null */
    ruleProblems: (RuleProblem | null)[] = []

    /** For each rule of the output triggers, the same */
    triggerProblems: (RuleProblem | null)[] = []

    timestampTokens = 'YYYY YY MM DD HH hh mm ss SSS'

    /** The variables a log file name may hold */
    fileNameVariables: Insertable[]
    /** What Xshell writes for the same, `%n` and its date tokens */
    xshellNameTokens: Insertable[]
    /** The tokens the format of a timestamp is written with */
    formatTokens: Insertable[]
    /** The date tokens as Xshell writes them, for the same format */
    xshellFormatTokens: Insertable[]

    /** The highlight rules, edited here and written to the config as a whole */
    rules: HighlightRule[]

    /** The quick commands, edited here and written to the config as a whole */
    quickCommands: QuickCommand[]

    /** The output trigger rules, edited here and written to the config as a whole */
    triggerRules: TriggerRule[]

    /** Whether an applied Xshell scheme can still be undone */
    presetUndoable = hasPresetBackup()

    /** How many commands the history holds right now */
    commandHistoryCount = 0

    /** Whether the AI bridge bearer token is revealed in plain text */
    showAiToken = false

    /** Whether the AI audit log table is expanded */
    showAiAudit = false

    private configSubscription: Subscription

    constructor (
        public config: ConfigService,
        private platform: PlatformService,
        private composeHistory: ComposeHistoryService,
        private ngbModal: NgbModal,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private sessionTools: SessionToolsService,
        public aiBridge: AiBridgeService,
    ) {
        this.cfg = getSessionToolsConfig(config)
        this.rules = this.cfg.highlight.rules.map(rule => ({ ...rule }))
        this.quickCommands = this.cfg.quickCommands.map(command => ({ ...command }))
        // a rule written by hand may leave "enabled" out, which means on: the list shows it as on
        this.triggerRules = this.cfg.triggers.rules.map(rule => ({ ...rule, enabled: triggerRuleEnabled(rule) }))
        this.rereadPatterns()
        // what each variable and token gives is worked out once: the sample session does not change
        const offered = (sampleOf: (text: string) => string) => (text: string): Insertable => ({
            text,
            tip: this.translate.instant(_('Put where the caret is. In the result above it is {sample}'), { sample: sampleOf(text) }),
        })
        const inTheName = offered(text => expandLogFileNamePart(text, SAMPLE_CONTEXT))
        const inTheTime = offered(text => formatTimestamp(text, SAMPLE_CONTEXT.date))
        const inTheXshellTime = offered(text => expandPercentDateTokens(text, SAMPLE_CONTEXT.date))
        this.fileNameVariables = ['{name}', '{type}', '{host}', '{user}', '{port}', '{date}', '{time}', '{year}', '{month}', '{day}', '{hour}', '{minute}', '{second}', '{millisecond}'].map(inTheName)
        this.xshellNameTokens = ['%n', '%Y', '%m', '%d', '%H', '%M', '%S', '%L'].map(inTheName)
        this.formatTokens = this.timestampTokens.split(' ').map(inTheTime)
        this.xshellFormatTokens = ['%Y', '%y', '%m', '%d', '%H', '%I', '%M', '%S', '%L'].map(inTheXshellTime)
        for (const type of KNOWN_SESSION_TYPES) {
            this.autoStartTypes[type] = this.cfg.log.autoStartTypes.includes(type)
        }
        this.readCommandHistoryCount()
        this.configSubscription = this.config.changed$.subscribe(() => {
            // Only replace local edit buffers when changed from outside (e.g. "Save as quick command" from a terminal),
            // never on our own async config.save() echo, otherwise inputs would be recreated and lose focus mid-typing.
            const latestQuick = this.cfg.quickCommands
            if (JSON.stringify(latestQuick) !== JSON.stringify(this.quickCommands)) {
                this.quickCommands = latestQuick.map(command => ({ ...command }))
            }
        })
    }

    trackByIndex (index: number): number {
        return index
    }

    ngOnDestroy (): void {
        this.configSubscription.unsubscribe()
    }

    readCommandHistoryCount (): void {
        this.commandHistoryCount = this.sessionTools.commandHistory().entries().length
    }

    clearCommandHistory (): void {
        this.sessionTools.commandHistory().clear()
        this.readCommandHistoryCount()
    }

    /** Saves every setting of the session tools, the shortcuts included, as a JSON file */
    async exportSettings (): Promise<void> {
        const data = {
            sessionTools: JSON.parse(JSON.stringify(this.cfg)),
            hotkeys: JSON.parse(JSON.stringify(this.config.store.hotkeys['session-tools'] ?? {})),
        }
        if (await downloadJson(this.platform, 'tabby-session-tools.json', data)) {
            this.notifications.notice(this.translate.instant(_('Settings exported')))
        }
    }

    /** Applies a settings file: what it contains replaces the settings here, profile settings excluded */
    async importSettings (): Promise<void> {
        const data = await this.readImported('tabby-session-tools.json', this.translate.instant(_('settings')))
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            if (data !== null) {
                this.notifications.error(this.translate.instant(_('The file has no settings')))
            }
            return
        }
        const file = data as { sessionTools?: Record<string, unknown>; hotkeys?: Record<string, unknown> }
        let changed = 0
        if (file.sessionTools && typeof file.sessionTools === 'object') {
            changed += applySettings(this.cfg as unknown as Record<string, unknown>, file.sessionTools)
        }
        if (file.hotkeys && typeof file.hotkeys === 'object') {
            this.config.store.hotkeys['session-tools'] ??= {}
            changed += applySettings(this.config.store.hotkeys['session-tools'] as Record<string, unknown>, file.hotkeys)
        }
        this.config.save()
        this.rules = this.cfg.highlight.rules.map(rule => ({ ...rule }))
        this.quickCommands = this.cfg.quickCommands.map(command => ({ ...command }))
        // a rule written by hand may leave "enabled" out, which means on: the list shows it as on
        this.triggerRules = this.cfg.triggers.rules.map(rule => ({ ...rule, enabled: triggerRuleEnabled(rule) }))
        this.rereadPatterns()
        this.notifications.notice(this.translate.instant(_('Imported {count} settings'), { count: changed }))
    }

    /**
     * Reads the pattern of every rule now that one may have changed, and says under the rule what
     * will not work. An expression that does not parse is skipped by the engines without a word,
     * and the rule only seems never to match.
     */
    private rereadPatterns (): void {
        const say = (pattern: string, options: PatternOptions): RuleProblem | null => {
            const problem = patternProblem(pattern, options)
            if (!problem) {
                return null
            }
            if (problem.kind === 'invalid') {
                return {
                    kind: 'error',
                    message: this.translate.instant(_('Not a valid regular expression, and skipped until it is fixed: {reason}'), { reason: problem.reason }),
                }
            }
            return {
                kind: 'warning',
                message: this.translate.instant(_('Written as /expression/flags? The slashes and what follows them are matched as typed: give only the expression itself.')),
            }
        }
        this.ruleProblems = this.rules.map(rule => say(rule.pattern, { isRegex: rule.isRegex, caseSensitive: rule.caseSensitive, wholeWord: rule.wholeWord }))
        this.triggerProblems = this.triggerRules.map(rule => say(rule.pattern, { isRegex: rule.isRegex, caseSensitive: rule.caseSensitive }))
    }

    save (): void {
        this.config.save()
    }

    /** Whether the old logs are being removed right now, so that it is not asked for twice at once */
    pruneBusy = false

    /** Removes the logs the retention setting says are too old, now, and says how many went */
    async pruneLogsNow (): Promise<void> {
        if (this.pruneBusy) {
            return
        }
        this.pruneBusy = true
        try {
            const days = this.cfg.log.retentionDays
            if (!(days > 0)) {
                this.notifications.notice(this.translate.instant(_('Logs are kept for good: the retention is 0 days.')))
                return
            }
            const result = await this.sessionTools.pruneLogs()
            if (result.errors.length) {
                this.notifications.error(this.translate.instant(_('{count} files could not be removed'), { count: result.errors.length }), result.errors.map(e => e.file).join('\n'))
            }
            if (result.removed.length) {
                this.notifications.notice(this.translate.instant(_('Removed {count} old logs'), { count: result.removed.length }))
            } else if (!result.errors.length) {
                this.notifications.notice(this.translate.instant(_('No log is older than {days} days'), { days }))
            }
        } finally {
            this.pruneBusy = false
        }
    }

    /**
     * Puts a variable or token in an input where its caret is, in place of what is selected there,
     * and leaves the caret after it. It goes in as if typed: the setting follows and is saved.
     */
    insertInto (input: HTMLInputElement, text: string): void {
        const start = input.selectionStart ?? input.value.length
        const end = input.selectionEnd ?? start
        input.value = input.value.slice(0, start) + text + input.value.slice(end)
        const caret = start + text.length
        input.focus()
        input.setSelectionRange(caret, caret)
        input.dispatchEvent(new Event('input'))
    }

    /** Shows the list of Xshell keys and what binding them would change */
    async showHotkeyPreset (): Promise<void> {
        await this.ngbModal.open(HotkeyPresetModalComponent, { size: 'lg' }).result.catch(() => false)
        this.presetUndoable = hasPresetBackup()
    }

    undoHotkeyPreset (): void {
        const count = undoPreset(this.config)
        this.config.save()
        this.presetUndoable = false
        this.notifications.notice(this.translate.instant(_('Restored {count} shortcuts'), { count }))
    }

    /** Tabby's own Hotkeys settings tab, where the shortcuts of the session tools can be changed */
    openHotkeys (): void {
        this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'hotkeys' } })
    }

    clearComposeHistory (): void {
        this.composeHistory.clearAll()
    }

    commitRules (): void {
        this.cfg.highlight.rules = this.rules
        this.rereadPatterns()
        this.save()
    }

    addRule (): void {
        this.rules = [...this.rules, newRule()]
        this.commitRules()
    }

    deleteRule (rule: HighlightRule): void {
        this.rules = this.rules.filter(x => x !== rule)
        this.commitRules()
    }

    setRegex (rule: HighlightRule, isRegex: boolean): void {
        rule.isRegex = isRegex
        this.commitRules()
    }

    toggleFlag (rule: HighlightRule, flag: 'caseSensitive' | 'bold' | 'wholeWord'): void {
        rule[flag] = !rule[flag]
        this.commitRules()
    }

    /** Asks for the group a rule belongs to; blank puts it with the ungrouped ones */
    async setRuleGroup (rule: HighlightRule): Promise<void> {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = this.translate.instant(_('Group of this rule'))
        modal.componentInstance.value = rule.group ?? ''
        const result: { value?: unknown } | null = await modal.result.catch(() => null)
        if (result === null) {
            return
        }
        const group = String(result.value ?? '').trim()
        if (group) {
            rule.group = group
        } else {
            Reflect.deleteProperty(rule, 'group')
        }
        this.commitRules()
    }

    /** Saves the rules as a JSON file */
    async exportRules (): Promise<void> {
        if (await downloadJson(this.platform, 'tabby-highlight-rules.json', this.rules)) {
            this.notifications.notice(this.translate.instant(_('Rules exported')))
        }
    }

    /** Replaces the rules with those from a JSON file, after asking */
    async importRules (): Promise<void> {
        const data = await this.readImported('tabby-highlight-rules.json', this.translate.instant(_('Highlight rules')))
        if (!data) {
            return
        }
        const rules: HighlightRule[] = []
        for (const item of Array.isArray(data) ? data : []) {
            if (item && typeof item === 'object' && typeof item.pattern === 'string' && item.pattern) {
                rules.push({
                    enabled: item.enabled !== false,
                    pattern: item.pattern,
                    isRegex: !!item.isRegex,
                    caseSensitive: !!item.caseSensitive,
                    wholeWord: !!item.wholeWord || undefined,
                    group: typeof item.group === 'string' && item.group ? item.group : undefined,
                    foreground: typeof item.foreground === 'string' ? item.foreground : null,
                    background: typeof item.background === 'string' ? item.background : null,
                    bold: !!item.bold,
                })
            }
        }
        if (!rules.length) {
            this.notifications.error(this.translate.instant(_('The file has no rules')))
            return
        }
        this.rules = rules
        this.cfg.highlight.enabled = true
        this.commitRules()
        this.notifications.notice(this.translate.instant(_('Imported {count} rules'), { count: rules.length }))
    }

    /** Saves the quick commands as a JSON file */
    async exportQuickCommands (): Promise<void> {
        if (await downloadJson(this.platform, 'tabby-quick-commands.json', this.quickCommands)) {
            this.notifications.notice(this.translate.instant(_('Quick commands exported')))
        }
    }

    /** Replaces the quick commands with those from a JSON file, after asking */
    async importQuickCommands (): Promise<void> {
        const data = await this.readImported('tabby-quick-commands.json', this.translate.instant(_('Quick commands')))
        if (!data) {
            return
        }
        const commands: QuickCommand[] = []
        for (const item of Array.isArray(data) ? data : []) {
            const normalized = normalizeQuickCommand(item)
            if (normalized) {
                commands.push(normalized)
            }
        }
        if (!commands.length) {
            this.notifications.error(this.translate.instant(_('The file has no commands')))
            return
        }
        this.quickCommands = commands
        this.commitQuickCommands()
        this.notifications.notice(this.translate.instant(_('Imported {count} commands'), { count: commands.length }))
    }

    /** Reads a JSON file and makes sure the user wants the current list replaced */
    private async readImported (fileName: string, what: string): Promise<unknown|null> {
        const data = await uploadJson(this.platform).catch(error => {
            this.notifications.error(this.translate.instant(_('Cannot read {file}'), { file: fileName }), String(error))
            return null
        })
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Replace the current {what} with the contents of the file?'), { what }),
            buttons: [this.translate.instant('Replace'), this.translate.instant('Cancel')],
            defaultId: 0,
            cancelId: 1,
        })
        return answer.response === 0 ? data : null
    }

    toggleBackground (rule: HighlightRule): void {
        rule.background = rule.background ? null : '#000000'
        this.commitRules()
    }

    commitQuickCommands (): void {
        this.cfg.quickCommands = this.quickCommands.map(command => ({ ...command }))
        this.save()
    }

    addQuickCommand (): void {
        this.quickCommands = [...this.quickCommands, { name: '', command: '', addNewLine: true }]
        this.commitQuickCommands()
    }

    clearRememberedPlaceholders (): void {
        this.sessionTools.clearRememberedInputs()
        this.notifications.notice(this.translate.instant(_('Cleared saved placeholder values')))
    }

    get rememberedPlaceholderCount (): number {
        return this.sessionTools.rememberedInputCount()
    }

    deleteQuickCommand (command: QuickCommand): void {
        this.quickCommands = this.quickCommands.filter(x => x !== command)
        this.commitQuickCommands()
    }

    commitTriggerRules (): void {
        this.cfg.triggers.rules = this.triggerRules
        this.rereadPatterns()
        this.save()
    }

    addTriggerRule (): void {
        this.triggerRules = [...this.triggerRules, {
            enabled: true,
            name: '',
            pattern: '',
            isRegex: false,
            caseSensitive: false,
            action: 'send',
            response: '',
            addNewLine: true,
            cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
            once: false,
        }]
        this.commitTriggerRules()
    }

    deleteTriggerRule (rule: TriggerRule): void {
        this.triggerRules = this.triggerRules.filter(x => x !== rule)
        this.commitTriggerRules()
    }

    toggleTriggerFlag (rule: TriggerRule, flag: 'isRegex' | 'caseSensitive' | 'addNewLine' | 'once'): void {
        rule[flag] = !rule[flag]
        this.commitTriggerRules()
    }

    async exportTriggerRules (): Promise<void> {
        if (await downloadJson(this.platform, 'tabby-triggers.json', this.triggerRules)) {
            this.notifications.notice(this.translate.instant(_('Trigger rules exported')))
        }
    }

    async importTriggerRules (): Promise<void> {
        const data = await this.readImported('tabby-triggers.json', this.translate.instant(_('Output triggers')))
        if (!data) {
            return
        }
        const rules: TriggerRule[] = []
        for (const item of Array.isArray(data) ? data : []) {
            const normalized = normalizeTriggerRule(item)
            if (normalized) {
                rules.push(normalized)
            }
        }
        if (!rules.length) {
            this.notifications.error(this.translate.instant(_('The file has no trigger rules')))
            return
        }
        this.triggerRules = rules
        this.cfg.triggers.enabled = true
        this.commitTriggerRules()
        this.notifications.notice(this.translate.instant(_('Imported {count} trigger rules'), { count: rules.length }))
    }

    setAddNewLine (command: QuickCommand, addNewLine: boolean): void {
        command.addNewLine = addNewLine
        this.commitQuickCommands()
    }

    setQuickCommandScope (command: QuickCommand, scope: ComposeSendScope): void {
        if (scope === 'pane') {
            Reflect.deleteProperty(command, 'scope')
        } else {
            command.scope = scope
        }
        this.commitQuickCommands()
    }

    toggleQuickLineByLine (command: QuickCommand): void {
        if (command.lineByLine) {
            Reflect.deleteProperty(command, 'lineByLine')
            Reflect.deleteProperty(command, 'lineDelayMs')
            // the pauses as recorded are waited between the lines, or not at all
            Reflect.deleteProperty(command, 'linePauses')
        } else {
            command.lineByLine = true
            command.lineDelayMs ??= DEFAULT_QUICK_LINE_DELAY_MS
        }
        this.commitQuickCommands()
    }

    quickCommandRows (command: QuickCommand): number {
        const lines = command.command.split(/\r\n?|\n/).length
        return Math.min(3, Math.max(1, lines))
    }

    quickCommandMeta (command: QuickCommand): string {
        const parts: string[] = []
        if (isMultiLineCommand(command.command)) {
            const count = command.command.replace(/\r\n?/g, '\n').split('\n').length
            parts.push(this.translate.instant(_('{count} lines'), { count }))
        }
        if (command.lineByLine) {
            if (pausesFit(command)) {
                parts.push(this.translate.instant(_('Line by line · pauses as recorded')))
            } else {
                const delay = command.lineDelayMs ?? DEFAULT_QUICK_LINE_DELAY_MS
                parts.push(this.translate.instant(_('Line by line · {ms} ms'), { ms: delay }))
            }
        }
        if (command.scope === 'broadcast') {
            parts.push(this.translate.instant(_('Broadcast sessions')))
        } else if (command.scope === 'all') {
            parts.push(this.translate.instant(_('All open tabs')))
        }
        if (!command.addNewLine) {
            parts.push(this.translate.instant(_('No line break')))
        }
        return parts.join(' · ')
    }

    async editQuickCommand (command: QuickCommand): Promise<void> {
        const result = await askQuickCommand(this.ngbModal, command, {
            title: _('Edit quick command'),
            existingGroups: [...new Set(this.quickCommands.map(item => item.group?.trim()).filter((g): g is string => !!g))],
        })
        if (!result) {
            return
        }
        const index = this.quickCommands.indexOf(command)
        if (index !== -1) {
            this.quickCommands = this.quickCommands.map((item, i) => (i === index ? result.command : item))
            this.commitQuickCommands()
        }
    }

    /** Moves a quick command up or down in the list: the list is the order the commands are shown in */
    moveQuickCommand (command: QuickCommand, offset: number): void {
        const moved = moveAt(this.quickCommands, this.quickCommands.indexOf(command), offset)
        if (moved !== this.quickCommands) {
            this.quickCommands = moved
            this.commitQuickCommands()
        }
    }

    setAutoStart (type: string, enabled: boolean): void {
        this.autoStartTypes[type] = enabled
        // types configured by hand but not listed above are kept
        const others = this.cfg.log.autoStartTypes.filter(x => !(x in this.autoStartTypes))
        this.cfg.log.autoStartTypes = [
            ...KNOWN_SESSION_TYPES.filter(x => this.autoStartTypes[x]),
            ...others,
        ]
        this.save()
    }

    async browseLogDirectory (): Promise<void> {
        const directory = await this.platform.pickDirectory()
        if (directory) {
            this.cfg.log.directory = directory
            this.save()
        }
    }

    get fileNamePreview (): string {
        return buildLogFilePath(this.cfg.log.directory, this.cfg.log.fileNamePattern, SAMPLE_CONTEXT)
    }

    get timestampPreview (): string {
        return formatTimestamp(this.cfg.timestamp.format, SAMPLE_CONTEXT.date)
    }

    copyAiToken (): void {
        if (!this.aiBridge.token) {
            return
        }
        this.platform.setClipboard({ text: this.aiBridge.token })
        this.notifications.notice(this.translate.instant(_('AI bearer token copied')))
    }

    async regenerateAiToken (): Promise<void> {
        await this.aiBridge.regenerateToken()
        this.notifications.notice(this.translate.instant(_('Generated a new AI bearer token')))
    }

    copyAiClientConfig (): void {
        this.platform.setClipboard({ text: this.aiBridge.clientConfigSnippet() })
        this.notifications.notice(this.translate.instant(_('MCP client config copied')))
    }

    get aiAuditEntries (): readonly AiAuditEntry[] {
        return this.aiBridge.auditEntries()
    }

    formatAuditTime (ts: number): string {
        return formatTimestamp('HH:mm:ss', new Date(ts))
    }

    clearAiAudit (): void {
        this.aiBridge.clearAuditLog()
    }
}
