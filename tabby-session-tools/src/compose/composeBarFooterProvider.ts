import { Injectable, Type } from '@angular/core'
import { TerminalTabFooterContent, TerminalTabFooterProvider } from 'tabby-terminal'

import { ComposeBarComponent } from './composeBar.component'

/** @hidden */
@Injectable()
export class ComposeBarFooterProvider extends TerminalTabFooterProvider {
    weight = 10

    getComponentType (): Type<TerminalTabFooterContent> {
        return ComposeBarComponent
    }
}
