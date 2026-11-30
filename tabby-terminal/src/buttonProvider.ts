import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, BaseTabComponent, SplitTabComponent, ToolbarButton, ToolbarButtonProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from './api/baseTerminalTab.component'

/** @hidden */
@Injectable()
export class FindButtonProvider extends ToolbarButtonProvider {
    constructor (
        private app: AppService,
        private translate: TranslateService,
    ) {
        super()
    }

    provide (): ToolbarButton[] {
        return [{
            icon: require('./icons/search.svg'),
            title: this.translate.instant(_('Find')),
            weight: 8,
            click: () => this.findInActiveTab(),
        }]
    }

    /** Opens the find dialog of the terminal that is active, the focused pane of a split included */
    private findInActiveTab (): void {
        const active: BaseTabComponent|null = this.app.activeTab
        const pane = active instanceof SplitTabComponent ? active.getFocusedTab() : active
        if (pane instanceof BaseTerminalTabComponent) {
            pane.openFindDialog()
        }
    }
}
