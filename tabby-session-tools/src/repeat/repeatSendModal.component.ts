import { Component, ElementRef, Input, OnInit, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import type { QuickCommand } from '../api'
import { DEFAULT_QUICK_LINE_DELAY_MS, isMultiLineCommand, suggestedQuickCommandName } from '../quick/quickSend'
import { DEFAULT_REPEAT_QUIET_MS, MIN_REPEAT_INTERVAL_MS } from './repeatSender'

export interface RepeatSendModalResult {
    text: string
    label: string
    intervalMs: number
    maxRuns: number
    sendImmediately: boolean
    waitForQuiet: boolean
    quietMs: number
    addNewLine: boolean
    lineByLine: boolean
    lineDelayMs: number
}

/** Configures a per-session repeated send timer */
@Component({
    templateUrl: './repeatSendModal.component.pug',
})
export class RepeatSendModalComponent implements OnInit {
    @Input() sessionName = ''
    @Input() quickCommands: QuickCommand[] = []
    @Input() initialText = ''

    @ViewChild('commandInput') commandInput?: ElementRef<HTMLTextAreaElement>

    selectedCommandIndex = -1
    text = ''
    label = ''
    intervalSeconds = 5
    maxRuns = 0
    sendImmediately = true
    waitForQuiet = true
    addNewLine = true
    lineByLine = false
    lineDelayMs = DEFAULT_QUICK_LINE_DELAY_MS

    constructor (private modal: NgbActiveModal) { }

    ngOnInit (): void {
        this.text = this.initialText
        setTimeout(() => {
            this.commandInput?.nativeElement.focus()
        })
    }

    get multiLine (): boolean {
        return isMultiLineCommand(this.text)
    }

    get minIntervalSeconds (): number {
        return MIN_REPEAT_INTERVAL_MS / 1000
    }

    get canStart (): boolean {
        return !!this.text.trim()
            && Number.isFinite(this.intervalSeconds)
            && this.intervalSeconds >= this.minIntervalSeconds
            && Number.isFinite(this.maxRuns)
            && this.maxRuns >= 0
    }

    onPickQuickCommand (): void {
        const command = this.quickCommands.at(this.selectedCommandIndex)
        if (!command) {
            return
        }
        this.text = command.command
        this.label = command.name
        this.addNewLine = command.addNewLine
        this.lineByLine = !!command.lineByLine
        this.lineDelayMs = typeof command.lineDelayMs === 'number' && Number.isFinite(command.lineDelayMs) && command.lineDelayMs >= 0
            ? Math.round(command.lineDelayMs)
            : DEFAULT_QUICK_LINE_DELAY_MS
    }

    onFormKeydown (event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault()
            this.cancel()
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            this.start()
        }
    }

    start (): void {
        if (!this.canStart) {
            return
        }
        const chosen = this.selectedCommandIndex >= 0 ? this.quickCommands.at(this.selectedCommandIndex) : undefined
        const label = chosen && chosen.command === this.text && this.label.trim()
            ? this.label.trim()
            : suggestedQuickCommandName(this.text) || this.text.trim()
        this.modal.close({
            text: this.text,
            label,
            intervalMs: Math.max(MIN_REPEAT_INTERVAL_MS, Math.round(this.intervalSeconds * 1000)),
            maxRuns: Math.max(0, Math.floor(this.maxRuns)),
            sendImmediately: this.sendImmediately,
            waitForQuiet: this.waitForQuiet,
            quietMs: DEFAULT_REPEAT_QUIET_MS,
            addNewLine: this.addNewLine,
            lineByLine: this.lineByLine,
            lineDelayMs: Number.isFinite(this.lineDelayMs) && this.lineDelayMs >= 0
                ? Math.round(this.lineDelayMs)
                : DEFAULT_QUICK_LINE_DELAY_MS,
        } as RepeatSendModalResult)
    }

    cancel (): void {
        this.modal.dismiss()
    }
}
