/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, HostBinding } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, ConfigService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'

import { getSessionToolsConfig, type HighlightRule, type QuickCommand, type SessionToolsConfig } from '../api'
import { ComposeHistoryService } from '../compose/composeHistory.service'
import { HotkeyPresetModalComponent } from '../hotkeyPresetModal.component'
import { hasPresetBackup, undoPreset } from '../hotkeyPreset'
import { buildLogFilePath, LogFileNameContext } from '../logging/logFileName'
import { formatTimestamp } from '../logging/timestamp'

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
    date: new Date(2026, 10, 29, 9, 30, 5),
}

/** @hidden */
@Component({
    templateUrl: './sessionToolsSettingsTab.component.pug',
})
export class SessionToolsSettingsTabComponent {
    @HostBinding('class.content-box') true = true
    cfg: SessionToolsConfig

    /** Which session types start recording automatically, by type */
    autoStartTypes: Record<string, boolean> = {}

    fileNameVariables = '{name} {type} {host} {user} {port} {date} {time} %n %Y%m%d %H%M%S'
    timestampTokens = 'YYYY YY MM DD HH hh mm ss SSS'

    /** The highlight rules, edited here and written to the config as a whole */
    rules: HighlightRule[]

    /** The quick commands, edited here and written to the config as a whole */
    quickCommands: QuickCommand[]

    /** Whether an applied Xshell scheme can still be undone */
    presetUndoable = hasPresetBackup()

    constructor (
        public config: ConfigService,
        private platform: PlatformService,
        private composeHistory: ComposeHistoryService,
        private ngbModal: NgbModal,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        this.cfg = getSessionToolsConfig(config)
        this.rules = this.cfg.highlight.rules.map(rule => ({ ...rule }))
        this.quickCommands = this.cfg.quickCommands.map(command => ({ ...command }))
        for (const type of KNOWN_SESSION_TYPES) {
            this.autoStartTypes[type] = this.cfg.log.autoStartTypes.includes(type)
        }
    }

    save (): void {
        this.config.save()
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

    toggleFlag (rule: HighlightRule, flag: 'caseSensitive' | 'bold'): void {
        rule[flag] = !rule[flag]
        this.commitRules()
    }

    toggleBackground (rule: HighlightRule): void {
        rule.background = rule.background ? null : '#000000'
        this.commitRules()
    }

    commitQuickCommands (): void {
        this.cfg.quickCommands = this.quickCommands
        this.save()
    }

    addQuickCommand (): void {
        this.quickCommands = [...this.quickCommands, { name: '', command: '', addNewLine: true }]
        this.commitQuickCommands()
    }

    deleteQuickCommand (command: QuickCommand): void {
        this.quickCommands = this.quickCommands.filter(x => x !== command)
        this.commitQuickCommands()
    }

    setAddNewLine (command: QuickCommand, addNewLine: boolean): void {
        command.addNewLine = addNewLine
        this.commitQuickCommands()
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
}
