import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { Component, ElementRef, Input, OnInit, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { TranslateService } from 'tabby-core'

import type { ComposeSendScope, QuickCommand } from '../api'
import { DEFAULT_QUICK_LINE_DELAY_MS, isMultiLineCommand, normalizedPauses, pausesFit } from './quickSend'

export interface QuickCommandModalResult {
    command: QuickCommand
    destination: 'global' | 'profile'
}

/** Creates or edits a quick command, including multi-line options and send target */
@Component({
    templateUrl: './quickCommandModal.component.pug',
})
export class QuickCommandModalComponent implements OnInit {
    @Input() title = 'Quick command'
    @Input() command: QuickCommand = { name: '', command: '', addNewLine: true }
    @Input() existingGroups: string[] = []
    @Input() allowDestination = false
    @Input() canSaveToProfile = false
    @Input() profileName = ''
    @Input() destination: 'global' | 'profile' = 'global'

    @ViewChild('nameInput') nameInput?: ElementRef<HTMLInputElement>

    name = ''
    commandText = ''
    group = ''
    addNewLine = true
    lineByLine = false
    lineDelayMs = DEFAULT_QUICK_LINE_DELAY_MS
    /** The pauses between the lines as they were recorded, when the command was recorded with them */
    pauses: number[] = []
    /** Whether the lines are to wait those pauses rather than the delay set for all of them */
    keepPauses = false
    scope: ComposeSendScope = 'pane'

    constructor (private modal: NgbActiveModal, private translate: TranslateService) { }

    ngOnInit (): void {
        this.name = this.command.name
        this.commandText = this.command.command
        this.group = this.command.group ?? ''
        this.addNewLine = this.command.addNewLine
        this.lineByLine = !!this.command.lineByLine
        this.lineDelayMs = typeof this.command.lineDelayMs === 'number' && Number.isFinite(this.command.lineDelayMs) && this.command.lineDelayMs >= 0
            ? Math.round(this.command.lineDelayMs)
            : DEFAULT_QUICK_LINE_DELAY_MS
        this.pauses = normalizedPauses(this.command.linePauses) ?? []
        this.keepPauses = pausesFit(this.command)
        this.scope = this.command.scope ?? 'pane'
        if (!this.canSaveToProfile) {
            this.destination = 'global'
        }
        setTimeout(() => {
            const el = this.nameInput?.nativeElement
            if (el) {
                el.focus()
                el.select()
            }
        })
    }

    get multiLine (): boolean {
        return isMultiLineCommand(this.commandText)
    }

    /** Whether the pauses recorded are for as many lines as the command has now */
    get pausesFit (): boolean {
        return this.pauses.length === this.linesSent - 1
    }

    /** Whether the lines wait the pauses as recorded */
    get usePauses (): boolean {
        return this.lineByLine && this.keepPauses && this.pausesFit
    }

    /** The pauses as recorded, as they are said: "0.8 s", "1 min 5 s" */
    get pausesText (): string {
        return this.pauses.map(ms => this.sayPause(ms)).join(', ')
    }

    /** The lines the command is sent as, one at a time: the ones with something in them */
    private get linesSent (): number {
        return this.commandText.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim()).length
    }

    private sayPause (ms: number): string {
        const seconds = Math.round(ms / 100) / 10
        if (seconds < 60) {
            return this.translate.instant(_('{seconds} s'), { seconds })
        }
        const minutes = Math.floor(seconds / 60)
        return this.translate.instant(_('{minutes} min {seconds} s'), { minutes, seconds: Math.round((seconds - minutes * 60) * 10) / 10 })
    }

    get canSave (): boolean {
        return !!this.name.trim() && !!this.commandText
    }

    onFormKeydown (event: KeyboardEvent): void {
        if (event.isComposing) {
            return
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            this.cancel()
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            this.save()
        }
    }

    onSingleLineEnter (event: KeyboardEvent): void {
        if (event.isComposing) {
            return
        }
        event.preventDefault()
        this.save()
    }

    save (): void {
        if (!this.canSave) {
            return
        }
        const result: QuickCommand = {
            name: this.name.trim(),
            command: this.commandText,
            addNewLine: this.addNewLine,
        }
        const trimmedGroup = this.group.trim()
        if (trimmedGroup) {
            result.group = trimmedGroup
        }
        if (this.lineByLine) {
            result.lineByLine = true
            result.lineDelayMs = Number.isFinite(this.lineDelayMs) && this.lineDelayMs >= 0
                ? Math.round(this.lineDelayMs)
                : DEFAULT_QUICK_LINE_DELAY_MS
            if (this.usePauses) {
                result.linePauses = [...this.pauses]
            }
        }
        if (this.scope !== 'pane') {
            result.scope = this.scope
        }
        this.modal.close({
            command: result,
            destination: this.allowDestination && this.canSaveToProfile ? this.destination : 'global',
        } as QuickCommandModalResult)
    }

    cancel (): void {
        this.modal.dismiss()
    }
}
