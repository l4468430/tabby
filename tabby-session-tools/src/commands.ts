import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import {
    AppService,
    BaseTabComponent,
    Command,
    CommandContext,
    CommandProvider,
    SplitTabComponent,
    ToolbarButton,
    ToolbarButtonProvider,
    TranslateService,
} from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { SessionToolsService } from './sessionTools.service'

/** The terminal pane a command should act on: the focused one inside a split */
function terminalPaneIn (tab: BaseTabComponent|undefined): BaseTerminalTabComponent<any>|null {
    const pane = tab instanceof SplitTabComponent ? tab.getFocusedTab() : tab
    return pane instanceof BaseTerminalTabComponent ? pane : null
}

/** @hidden */
@Injectable()
export class QuickCommandsProvider extends CommandProvider {
    constructor (private tools: SessionToolsService) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const pane = terminalPaneIn(context.tab)
        return (pane ? this.tools.quickCommandsFor(pane) : this.tools.quickCommands()).map(command => ({
            id: `session-tools:quick-command:${command.name}`,
            label: this.tools.quickCommandLabel(command),
            sublabel: command.command,
            run: async () => this.tools.sendQuickCommand(command, pane),
        }))
    }
}

/** @hidden */
@Injectable()
export class QuickCommandsToolbarButton extends ToolbarButtonProvider {
    constructor (
        private tools: SessionToolsService,
        private app: AppService,
        private translate: TranslateService,
    ) {
        super()
    }

    provide (): ToolbarButton[] {
        return [{
            icon: require('./icons/bolt.svg'),
            title: this.translate.instant(_('Quick commands')),
            weight: 9,
            submenu: async () => {
                const commands = this.tools.quickCommands()
                if (commands.length) {
                    return commands.map(command => ({ title: this.tools.quickCommandLabel(command), click: () => this.tools.sendQuickCommand(command).catch(() => null) }))
                }
                // the toolbar is only built at startup, so the button cannot appear with the first command
                return [{ title: this.translate.instant(_('Set up quick commands…')), click: () => this.openSettings() }]
            },
        }]
    }

    private openSettings (): void {
        this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'session-tools' } })
    }
}
