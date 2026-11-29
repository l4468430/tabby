import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class SessionToolsHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        { id: 'session-tools.toggle-logging', name: this.translate.instant(_('Toggle session log recording')) },
        { id: 'session-tools.toggle-compose-bar', name: this.translate.instant(_('Show or hide the compose bar')) },
        { id: 'session-tools.focus-compose-bar', name: this.translate.instant(_('Focus the compose bar')) },
        { id: 'session-tools.quick-commands', name: this.translate.instant(_('Quick commands')) },
    ]

    constructor (private translate: TranslateService) {
        super()
    }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
