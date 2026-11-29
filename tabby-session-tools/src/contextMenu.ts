import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { BaseTabComponent, MenuItemOptions, TabContextMenuItemProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { ENCODINGS } from './middleware/encodingMiddleware'
import { groupQuickCommands } from './quick/placeholders'
import { SessionToolsService } from './sessionTools.service'
import type { QuickCommand } from './api'

/** @hidden */
@Injectable()
export class SessionToolsContextMenu extends TabContextMenuItemProvider {
    weight = 5

    constructor (
        private tools: SessionToolsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async getItems (tab: BaseTabComponent, tabHeader?: boolean): Promise<MenuItemOptions[]> {
        if (tabHeader) {
            return []
        }
        if (!(tab instanceof BaseTerminalTabComponent)) {
            return []
        }
        const items: MenuItemOptions[] = [
            {
                type: 'checkbox',
                label: this.translate.instant(_('Record session log')),
                checked: this.tools.isLogging(tab),
                click: () => this.tools.toggleLogging(tab),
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
                type: 'checkbox',
                label: this.translate.instant(_('Compose bar')),
                sublabel: this.tools.composeBarOverriddenFor(tab) ? this.translate.instant(_('Set for this session only')) : undefined,
                checked: this.tools.composeBarEnabledFor(tab),
                click: () => {
                    this.tools.setComposeBarFor(tab, !this.tools.composeBarEnabledFor(tab)).catch(() => null)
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
        if (commands.length) {
            items.push({
                label: this.translate.instant(_('Quick commands')),
                submenu: this.quickCommandMenu(commands, tab),
            })
        }
        return items
    }

    /** Commands without a group first, then one submenu per group */
    private quickCommandMenu (commands: QuickCommand[], tab: BaseTerminalTabComponent<any>): MenuItemOptions[] {
        const entry = (command: QuickCommand): MenuItemOptions => ({
            label: command.name,
            sublabel: command.command,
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
        return items[0]?.type === 'separator' ? items.slice(1) : items
    }
}
