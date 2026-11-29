import { Injectable } from '@angular/core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'

import { SessionToolsService } from './sessionTools.service'

/** @hidden */
@Injectable()
export class SessionToolsDecorator extends TerminalDecorator {
    constructor (private tools: SessionToolsService) {
        super()
    }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        // Synchronous on purpose: attach() runs before the session's buffered output is released,
        // so the very first lines of a session are logged too.
        this.tools.attachToTab(terminal)
        this.subscribeUntilDetached(
            terminal,
            terminal.sessionChanged$.subscribe(() => this.tools.onSessionChanged(terminal)),
        )
        this.subscribeUntilDetached(
            terminal,
            terminal.destroyed$.subscribe(() => this.tools.detachFromTab(terminal)),
        )
    }

    detach (terminal: BaseTerminalTabComponent<any>): void {
        super.detach(terminal)
        this.tools.detachFromTab(terminal)
    }
}
