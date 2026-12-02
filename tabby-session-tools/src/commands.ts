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

import { quickCommandPreview } from './quick/quickSend'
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
            sublabel: quickCommandPreview(command.command),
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
            // The toolbar takes a click and nothing else: the list of commands opens as with the
            // hotkey, rebuilt each time, so that it has the commands as they are set up now.
            click: () => this.showQuickCommands(),
        }]
    }

    /** Shows the quick commands of the terminal being worked in, to pick one from; the settings, when none are set up */
    private async showQuickCommands (): Promise<void> {
        const pane = terminalPaneIn(this.app.activeTab ?? undefined)
        const commands = pane ? this.tools.quickCommandsFor(pane) : this.tools.quickCommands()
        if (commands.length) {
            await this.tools.showQuickCommands()
        } else {
            this.openSettings()
        }
    }

    private openSettings (): void {
        this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'session-tools' } })
    }
}
