import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { ToastrModule } from 'ngx-toastr'
import { NgxFilesizeModule } from 'ngx-filesize'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import TabbyCoreModule, { ConfigProvider, HotkeysService, ProfilesService, TabRecoveryProvider, HotkeyProvider, ProfileProvider, TranslateService, type PartialProfile } from 'tabby-core'
import TabbyTerminalModule from 'tabby-terminal'

import { SerialProfileSettingsComponent } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'

import { SerialConfigProvider } from './config'
import { RecoveryProvider } from './recoveryProvider'
import { SerialHotkeyProvider } from './hotkeys'
import { SerialProfilesService } from './profiles'
import type { SerialProfile } from './api'

/** @hidden */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        ToastrModule,
        NgxFilesizeModule,
        TabbyCoreModule,
        TabbyTerminalModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SerialConfigProvider, multi: true },
        { provide: ProfileProvider, useClass: SerialProfilesService, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: SerialHotkeyProvider, multi: true },
    ],
    declarations: [
        SerialProfileSettingsComponent,
        SerialTabComponent,
    ],
})
export default class SerialModule { // eslint-disable-line @typescript-eslint/no-extraneous-class
    constructor (
        hotkeys: HotkeysService,
        profilesService: ProfilesService,
        translate: TranslateService,
    ) {
        // the "serial" hotkey was described but never handled: open a serial connection, asking for the port
        hotkeys.hotkey$.subscribe(hotkey => {
            if (hotkey === 'serial') {
                profilesService.openNewTabForProfile({
                    id: 'serial:template',
                    type: 'serial',
                    name: translate.instant(_('Serial connection')),
                    group: '',
                    isBuiltin: true,
                    isTemplate: true,
                } as PartialProfile<SerialProfile>).catch(() => null)
            }
        })
    }
}

export { SerialTabComponent }
export { SerialSession } from './api'
