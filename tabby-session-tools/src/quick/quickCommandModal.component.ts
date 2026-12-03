import { Component, ElementRef, Input, OnInit, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import type { ComposeSendScope, QuickCommand } from '../api'
import { DEFAULT_QUICK_LINE_DELAY_MS, isMultiLineCommand } from './quickSend'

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
    scope: ComposeSendScope = 'pane'

    constructor (private modal: NgbActiveModal) { }

    ngOnInit (): void {
        this.name = this.command.name
        this.commandText = this.command.command
        this.group = this.command.group ?? ''
        this.addNewLine = this.command.addNewLine
        this.lineByLine = !!this.command.lineByLine
        this.lineDelayMs = typeof this.command.lineDelayMs === 'number' && Number.isFinite(this.command.lineDelayMs) && this.command.lineDelayMs >= 0
            ? Math.round(this.command.lineDelayMs)
            : DEFAULT_QUICK_LINE_DELAY_MS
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
