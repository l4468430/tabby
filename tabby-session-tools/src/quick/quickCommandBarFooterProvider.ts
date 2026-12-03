import { Injectable, Type } from '@angular/core'
import { TerminalTabFooterContent, TerminalTabFooterProvider } from 'tabby-terminal'

import { QuickCommandBarComponent } from './quickCommandBar.component'

/** Places the quick command bar under every terminal pane, stacked above the compose bar */
@Injectable()
export class QuickCommandBarFooterProvider extends TerminalTabFooterProvider {
    weight = 5

    getComponentType (): Type<TerminalTabFooterContent> {
        return QuickCommandBarComponent
    }
}
