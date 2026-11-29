import { Component, OnInit } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { ConfigService, HotkeysService } from 'tabby-core'

import { applyPreset, hotkeyName, planPreset, PresetPlan, sequences, Strokes } from './hotkeyPreset'

/** One line of the table the dialog shows */
interface ShownRow {
    name: string
    xshellKeys: string[]
    before: string
    after: string
    changed: boolean
}

/** Shows what the Xshell scheme changes and applies it on request */
@Component({
    templateUrl: './hotkeyPresetModal.component.pug',
})
export class HotkeyPresetModalComponent implements OnInit {
    rows: ShownRow[] = []

    /** Tabby shortcuts that lose their keys because the scheme needs them */
    displacedNames: string[] = []

    constructor (
        public config: ConfigService,
        private hotkeys: HotkeysService,
        private modal: NgbActiveModal,
    ) { }

    ngOnInit (): void {
        const plan: PresetPlan = planPreset(this.config)
        this.rows = plan.rows.map(row => ({
            name: row.action,
            xshellKeys: row.unchanged ? row.xshell.split(' … ') : row.xshell.split('-'),
            before: this.describe(row.before),
            after: this.describe(row.after),
            changed: !row.unchanged && this.describe(row.before) !== this.describe(row.after),
        }))
        this.displacedNames = plan.displaced.map(item => hotkeyName(this.hotkeys, item.id))
    }

    /** "Ctrl-Shift-R", "Ctrl-A / Ctrl-B" or "Ctrl-K Ctrl-X" for a sequence */
    private describe (strokes: Strokes | undefined): string {
        return strokes ? sequences(strokes).map(sequence => sequence.join(' ')).join(' / ') : ''
    }

    apply (): void {
        applyPreset(this.config, planPreset(this.config))
        this.config.save()
        this.modal.close(true)
    }

    cancel (): void {
        this.modal.dismiss()
    }
}
