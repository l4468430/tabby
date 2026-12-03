import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, BaseTabComponent, MenuItemOptions, TabContextMenuItemProvider, TranslateService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { ENCODINGS } from './middleware/encodingMiddleware'
import { groupQuickCommands } from './quick/placeholders'
import { cleanCapturedCommand, quickCommandPreview } from './quick/quickSend'
import { SessionToolsService } from './sessionTools.service'
import type { QuickCommand } from './api'

/** @hidden */
@Injectable()
export class SessionToolsContextMenu extends TabContextMenuItemProvider {
    weight = 5

    constructor (
        private tools: SessionToolsService,
        private translate: TranslateService,
        private app: AppService,
    ) {
        super()
    }

    async getItems (tab: BaseTabComponent, tabHeader?: boolean): Promise<MenuItemOptions[]> {
        if (!(tab instanceof BaseTerminalTabComponent)) {
            return []
        }
        if (tabHeader) {
            return [this.logMenu(tab)]
        }
        const items: MenuItemOptions[] = [
            {
                type: 'checkbox',
                label: this.translate.instant(_('Record session log')),
                checked: this.tools.isLogging(tab),
                click: () => this.tools.toggleLogging(tab),
            },
            {
                type: 'checkbox',
                label: this.translate.instant(_('Pause recording')),
                enabled: this.tools.isLogging(tab),
                checked: this.tools.isLoggingPaused(tab),
                click: () => this.tools.toggleLoggingPaused(tab),
            },
            {
                label: this.translate.instant(_('Open log folder')),
                click: () => this.tools.openLogFolder(tab),
            },
            {
                label: this.translate.instant(_('View the current log')),
                click: () => this.tools.viewLog(tab),
            },
            {
                label: this.translate.instant(_('Open the current log')),
                click: () => this.tools.openCurrentLog(tab),
            },
            {
                label: this.translate.instant(_('Copy the path of the current log')),
                enabled: !!this.tools.getLogFilePath(tab),
                click: () => this.tools.copyLogFilePath(tab),
            },
            {
                type: 'checkbox',
                label: this.translate.instant(_('Compose bar')),
                sublabel: this.tools.composeBarOverriddenFor(tab) ? this.translate.instant(_('Set for this session only')) : undefined,
                checked: this.tools.composeBarEnabledFor(tab),
                click: () => {
                    this.tools.setComposeBarFor(tab, !this.tools.composeBarEnabledFor(tab)).catch(() => null)
                },
            },
            {
                type: 'checkbox',
                label: this.translate.instant(_('Quick command bar')),
                sublabel: this.tools.quickCommandBarOverriddenFor(tab) ? this.translate.instant(_('Set for this session only')) : undefined,
                checked: this.tools.quickCommandBarEnabledFor(tab),
                click: () => {
                    this.tools.setQuickCommandBarFor(tab, !this.tools.quickCommandBarEnabledFor(tab)).catch(() => null)
                },
            },
            {
                type: 'checkbox',
                label: this.translate.instant(_('Output triggers')),
                checked: this.tools.triggersEnabledFor(tab),
                click: () => {
                    this.tools.setTriggersFor(tab, !this.tools.triggersEnabledFor(tab)).catch(() => null)
                },
            },
        ]
        items.push({
            type: 'checkbox',
            label: this.translate.instant(_('Broadcast session')),
            sublabel: this.translate.instant(_('What is typed or composed goes to every session checked this way')),
            checked: this.tools.isBroadcastTab(tab),
            click: () => this.tools.toggleBroadcastTab(tab),
        })
        const currentEncoding = this.tools.encodingFor(tab)
        items.push({
            label: this.translate.instant(_('Encoding')),
            sublabel: this.translate.instant(ENCODINGS.find(info => info.id === currentEncoding)?.label ?? currentEncoding),
            submenu: ENCODINGS.map(info => ({
                type: 'radio',
                label: this.translate.instant(info.label),
                checked: info.id === currentEncoding,
                click: () => this.tools.setEncodingFor(tab, info.id).catch(() => null),
            })),
        })
        const commands = this.tools.quickCommandsFor(tab)
        items.push({
            label: this.translate.instant(_('Quick commands')),
            submenu: this.quickCommandMenu(commands, tab),
        })
        const repeat = this.tools.repeatStateFor(tab)
        if (repeat) {
            const seconds = repeat.intervalMs / 1000
            const progress = repeat.maxRuns > 0 ? `${repeat.sentCount}/${repeat.maxRuns}` : String(repeat.sentCount)
            items.push({
                label: this.translate.instant(_('Stop repeat send')),
                sublabel: `${repeat.label} · ${progress} · ${seconds}s`,
                click: () => this.tools.stopRepeatSend(tab),
            })
        } else {
            items.push({
                label: this.translate.instant(_('Repeat send…')),
                enabled: !!tab.session?.open,
                click: () => { this.tools.openRepeatSend(tab).catch(() => null) },
            })
        }
        const aiAccess = this.tools.aiBridge.accessFor(tab)
        const aiBusy = this.tools.aiBridge.isBusy(tab)
        const aiLabel = aiAccess === 'write'
            ? this.translate.instant(_('Read & execute'))
            : (aiAccess === 'read' ? this.translate.instant(_('Read-only')) : this.translate.instant(_('Off')))
        const aiSubmenu: MenuItemOptions[] = [
            {
                type: 'radio',
                label: this.translate.instant(_('Off')),
                checked: aiAccess === 'off',
                click: () => this.tools.aiBridge.setAccessFor(tab, 'off'),
            },
            {
                type: 'radio',
                label: this.translate.instant(_('Read-only')),
                checked: aiAccess === 'read',
                click: () => this.tools.aiBridge.setAccessFor(tab, 'read'),
            },
            {
                type: 'radio',
                label: this.translate.instant(_('Read & execute')),
                checked: aiAccess === 'write',
                click: () => this.tools.aiBridge.setAccessFor(tab, 'write'),
            },
        ]
        if (aiBusy) {
            aiSubmenu.push({ type: 'separator' }, {
                label: this.translate.instant(_('Abort AI action')),
                click: () => { this.tools.aiBridge.abortTab(tab) },
            })
        }
        items.push({
            label: this.translate.instant(_('AI access')),
            sublabel: aiLabel,
            submenu: aiSubmenu,
        })
        return items
    }

    /** The log menu of the tab's header, laid out like the one Xshell has in its File menu */
    private logMenu (tab: BaseTerminalTabComponent<any>): MenuItemOptions {
        const t = (text: string) => this.translate.instant(text)
        const logging = this.tools.isLogging(tab)
        const file = this.tools.getLogFilePath(tab)
        const separator: MenuItemOptions = { type: 'separator' }
        return {
            label: t(_('Log')),
            sublabel: file ?? undefined,
            submenu: [
                { label: t(_('Log settings…')), click: () => this.openSettings() },
                separator,
                { label: t(_('Start recording')), enabled: !logging, click: () => this.tools.startLogging(tab) },
                { label: t(_('Stop recording')), enabled: logging, click: () => this.tools.stopLogging(tab) },
                {
                    type: 'checkbox',
                    label: t(_('Pause recording')),
                    enabled: logging,
                    checked: this.tools.isLoggingPaused(tab),
                    click: () => this.tools.toggleLoggingPaused(tab),
                },
                separator,
                { label: t(_('Open log folder')), click: () => this.tools.openLogFolder(tab) },
                { label: t(_('Open the current log')), enabled: !!file, click: () => this.tools.openCurrentLog(tab) },
                { label: t(_('View the current log')), enabled: !!file, click: () => this.tools.viewLog(tab) },
                { label: t(_('Copy the path of the current log')), enabled: !!file, click: () => this.tools.copyLogFilePath(tab) },
            ],
        }
    }

    private openSettings (): void {
        this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'session-tools' } })
    }

    /** Commands without a group first, then one submenu per group, followed by save actions */
    private quickCommandMenu (commands: QuickCommand[], tab: BaseTerminalTabComponent<any>): MenuItemOptions[] {
        const entry = (command: QuickCommand): MenuItemOptions => ({
            label: command.name,
            sublabel: quickCommandPreview(command.command),
            click: () => this.tools.sendQuickCommand(command, tab).catch(() => null),
        })
        const separator = { type: 'separator' as const }
        const items: MenuItemOptions[] = []
        for (const bucket of groupQuickCommands(commands)) {
            if (bucket.group) {
                items.push(separator, { label: bucket.group, submenu: bucket.commands.map(entry) })
            } else {
                items.push(...bucket.commands.map(entry))
            }
        }
        const cleaned = items[0]?.type === 'separator' ? items.slice(1) : items
        if (cleaned.length) {
            cleaned.push(separator)
        }
        const selection = cleanCapturedCommand(tab.frontend?.getSelection() ?? '')
        cleaned.push({
            label: this.translate.instant(selection ? _('Save selection as quick command…') : _('Save as quick command…')),
            click: () => {
                this.tools.openSaveQuickCommand(tab, selection ? { command: selection } : undefined).catch(() => null)
            },
        })
        cleaned.push({
            label: this.translate.instant(_('Save from command history…')),
            enabled: this.tools.commandHistory().entries().length > 0,
            click: () => { this.tools.saveFromCommandHistory(tab).catch(() => null) },
        })
        cleaned.push(separator)
        if (this.tools.isRecordingCommands(tab)) {
            cleaned.push({
                label: this.translate.instant(_('Stop recording commands ({count})'), { count: this.tools.recordedCommandCount(tab) }),
                click: () => { this.tools.stopCommandRecording(tab).catch(() => null) },
            })
            cleaned.push({
                label: this.translate.instant(_('Discard recording')),
                click: () => { this.tools.discardCommandRecording(tab) },
            })
        } else {
            cleaned.push({
                label: this.translate.instant(_('Record commands')),
                enabled: !!tab.session?.open,
                click: () => { this.tools.startCommandRecording(tab) },
            })
        }
        return cleaned
    }
}
