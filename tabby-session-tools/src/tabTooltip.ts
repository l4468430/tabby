import { Injectable } from '@angular/core'
import { BaseTabComponent, SplitTabComponent, TabTooltipProvider } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { SessionToolsService } from './sessionTools.service'

/** Puts the notes kept on a session's profile under its tab's title */
@Injectable()
export class SessionToolsTabTooltip extends TabTooltipProvider {
    constructor (private tools: SessionToolsService) {
        super()
    }

    tooltipFor (tab: BaseTabComponent): string | null {
        let pane: BaseTabComponent | null = tab
        if (tab instanceof SplitTabComponent) {
            pane = tab.getFocusedTab()
        }
        if (!(pane instanceof BaseTerminalTabComponent)) {
            return null
        }
        return this.tools.settingsFor(pane).notes.trim() || null
    }
}
