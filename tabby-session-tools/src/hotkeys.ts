import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class SessionToolsHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        { id: 'session-tools.toggle-logging', name: this.translate.instant(_('Toggle session log recording')) },
        { id: 'session-tools.toggle-log-pause', name: this.translate.instant(_('Pause or resume the session log')) },
        { id: 'session-tools.toggle-compose-bar', name: this.translate.instant(_('Show or hide the compose bar')) },
        { id: 'session-tools.toggle-quick-command-bar', name: this.translate.instant(_('Show or hide the quick command bar')) },
        { id: 'session-tools.focus-compose-bar', name: this.translate.instant(_('Focus the compose bar')) },
        { id: 'session-tools.quick-commands', name: this.translate.instant(_('Quick commands')) },
        { id: 'session-tools.save-quick-command', name: this.translate.instant(_('Save as quick command')) },
        { id: 'session-tools.toggle-command-recording', name: this.translate.instant(_('Start or stop recording commands')) },
        { id: 'session-tools.repeat-send', name: this.translate.instant(_('Start or stop repeated send')) },
        { id: 'session-tools.toggle-highlight', name: this.translate.instant(_('Toggle keyword highlighting')) },
        { id: 'session-tools.toggle-timestamp', name: this.translate.instant(_('Toggle timestamps in the terminal')) },
        { id: 'session-tools.view-current-log', name: this.translate.instant(_('View the current session log')) },
        { id: 'session-tools.open-log-folder', name: this.translate.instant(_('Open the log folder')) },
        { id: 'session-tools.focus-broadcast-tabs', name: this.translate.instant(_('Type in every broadcast session')) },
        { id: 'session-tools.command-history', name: this.translate.instant(_('Pick a command from the history to run again')) },
    ]

    constructor (private translate: TranslateService) {
        super()
    }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
