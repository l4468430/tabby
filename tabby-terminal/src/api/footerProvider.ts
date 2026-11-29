import { Type } from '@angular/core'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'

/** A component rendered at the bottom of a terminal pane by `terminal-tab-footer` */
export interface TerminalTabFooterContent {
    tab?: BaseTerminalTabComponent<any>
}

/**
 * Extend to add a component to the bottom of every terminal pane
 */
export abstract class TerminalTabFooterProvider {
    weight = 0

    abstract getComponentType (): Type<TerminalTabFooterContent>
}
