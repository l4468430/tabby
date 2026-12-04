import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import {
    BaseTabComponent,
    Command,
    CommandContext,
    CommandProvider,
    SplitTabComponent,
    ToolbarButton,
    ToolbarButtonProvider,
    TranslateService,
} from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { quickCommandPreview } from './quick/quickSend'
import { QuickCommandsPanelService } from './quick/quickCommandsPanel.service'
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
        return (pane ? this.tools.quickCommandsFor(pane) : this.tools.quickCommands()).map((command, index) => ({
            // the place and the group tell apart commands that share a name
            id: `session-tools:quick-command:${index}:${command.group ?? ''}:${command.name}`,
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
        private panel: QuickCommandsPanelService,
        private translate: TranslateService,
    ) {
        super()
    }

    provide (): ToolbarButton[] {
        return [{
            icon: require('./icons/bolt.svg'),
            title: this.translate.instant(_('Quick commands')),
            weight: 9,
            click: () => this.panel.toggle(),
        }]
    }
}
