/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input } from '@angular/core'

import { PlatformService, TranslateService } from 'tabby-core'
import { LoginScript } from '../middleware/loginScriptProcessing'

/** @hidden */
@Component({
    selector: 'login-scripts-settings',
    templateUrl: './loginScriptsSettings.component.pug',
})
export class LoginScriptsSettingsComponent {
    /** The options that hold the scripts; profiles of session types without them may lack the list */
    @Input() options: { scripts?: LoginScript[] }
    scripts: LoginScript[]

    constructor (
        private platform: PlatformService,
        private translate: TranslateService,
    ) { }

    ngOnInit () {
        this.options.scripts ??= []
        this.scripts = this.options.scripts
    }

    moveScript (script: LoginScript, offset: number): void {
        const index = this.scripts.indexOf(script)
        const target = index + offset
        if (index === -1 || target < 0 || target >= this.scripts.length) {
            return
        }
        this.scripts = [...this.scripts]
        this.scripts.splice(index, 1)
        this.scripts.splice(target, 0, script)
    }

    async deleteScript (script: LoginScript) {
        if ((await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant('Delete this script?'),
                detail: script.expect,
                buttons: [
                    this.translate.instant('Delete'),
                    this.translate.instant('Keep'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0) {
            this.scripts = this.scripts.filter(x => x !== script)
        }
    }

    addScript () {
        this.scripts.push({ expect: '', send: '' })
    }

    save () {
        this.options.scripts = this.scripts
    }
}
