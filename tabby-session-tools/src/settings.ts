import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { SettingsTabProvider } from 'tabby-settings'

import { SessionToolsSettingsTabComponent } from './settings/sessionToolsSettingsTab.component'

/** @hidden */
@Injectable()
export class SessionToolsSettingsTabProvider extends SettingsTabProvider {
    id = 'session-tools'
    icon = 'toolbox'
    title = _('Session tools')
    weight = 40

    getComponentType (): any {
        return SessionToolsSettingsTabComponent
    }
}
