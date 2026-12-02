import { Component, ElementRef, HostBinding, Input, OnDestroy, OnInit, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { ComposeHistory, arrowBrowsesHistory } from './composeHistory'
import { ComposeHistoryService } from './composeHistory.service'
import { SessionToolsService } from '../sessionTools.service'
import { ComposeSendScope } from './composeSend'

/** How tall the compose box may grow, in text rows */
const MAX_ROWS = 8

/**
 * The compose bar under a terminal pane: type text, send it to the session with Enter (Shift+Enter
 * for a new line), browse what was sent before with Up and Down, and choose where it goes.
 */
@Component({
    selector: 'session-tools-compose-bar',
    templateUrl: './composeBar.component.pug',
    styleUrls: ['./composeBar.component.scss'],
})
export class ComposeBarComponent implements OnInit, OnDestroy {
    @Input() tab: BaseTerminalTabComponent<any>
    @ViewChild('input') input: ElementRef<HTMLTextAreaElement>

    text = ''
    history: ComposeHistory

    private index = -1
    private draft = ''

    constructor (
        private tools: SessionToolsService,
        private historyService: ComposeHistoryService,
        private translate: TranslateService,
    ) {
        this.history = historyService.historyFor({ id: '' })
    }

    /** Where this bar sends to; one setting for every compose bar, kept across restarts */
    get scope (): ComposeSendScope {
        return this.tools.sendScope
    }

    /** Hidden when the compose bar is off globally, unless this tab's profile decides otherwise */
    @HostBinding('class.d-none') get hidden (): boolean {
        return !this.tools.composeBarEnabledFor(this.tab)
    }

    ngOnInit (): void {
        this.history = this.historyService.historyFor(this.tab.profile)
        this.tools.registerComposeBar(this.tab, this)
    }

    ngOnDestroy (): void {
        this.tools.unregisterComposeBar(this.tab, this)
    }

    /** Moves the keyboard focus into the input */
    focus (): void {
        this.input.nativeElement.focus()
    }

    get logging (): boolean {
        return this.tools.isLogging(this.tab)
    }

    get logFilePath (): string | null {
        return this.tools.getLogFilePath(this.tab)
    }

    get logTooltip (): string {
        if (this.logging) {
            return this.translate.instant(_('Recording to {file} - click to stop'), { file: this.logFilePath })
        }
        return this.translate.instant(_('Record session log'))
    }

    get historyEntries (): string[] {
        return this.history.entries()
    }

    /** How many sessions a compose bar with the broadcast scope sends to */
    get broadcastCount (): number {
        return this.tools.broadcastSessions().length
    }

    setScope (scope: ComposeSendScope): void {
        this.tools.setSendScope(scope)
    }

    toggleLogging (): void {
        this.tools.toggleLogging(this.tab)
    }

    get sendScopeTooltip (): string {
        switch (this.scope) {
            case 'all':
                return this.translate.instant(_('Sending to all tabs'))
            case 'broadcast':
                return this.translate.instant(this.broadcastCount === 1 ? _('Sending to 1 broadcast session') : _('Sending to {count} broadcast sessions'), { count: this.broadcastCount })
            default:
                return this.translate.instant(_('Sending to this pane'))
        }
    }

    /** Grows the box with its text, up to a maximum */
    onInput (): void {
        const input = this.input.nativeElement
        input.style.height = 'auto'
        input.style.height = `${Math.min(input.scrollHeight, MAX_ROWS * parseFloat(getComputedStyle(input).lineHeight))}px`
    }

    /** Puts an old entry into the input for editing */
    useEntry (entry: string): void {
        this.text = entry
        this.index = -1
        this.focus()
    }

    clearHistory (): void {
        this.history.clear()
        this.index = -1
    }

    send (): void {
        const text = this.text
        if (!text.trim() || !this.tab.session?.open) {
            return
        }
        this.tools.sendComposed(text, this.tools.targetsFor(this.scope, this.tab))
        this.history.add(text)
        this.text = ''
        this.index = -1
        this.draft = ''
        setTimeout(() => this.onInput())
    }

    /** Saves the current draft as a quick command, keeping the bar's line-by-line and scope settings */
    saveAsQuickCommand (): void {
        if (!this.text.trim()) {
            return
        }
        const compose = this.tools.tools.compose
        this.tools.openSaveQuickCommand(this.tab, {
            command: this.text,
            addNewLine: true,
            lineByLine: compose.lineByLine || undefined,
            lineDelayMs: compose.lineByLine ? compose.lineDelayMs : undefined,
            scope: this.scope !== 'pane' ? this.scope : undefined,
        }).catch(() => null)
    }

    onKeydown (event: KeyboardEvent): void {
        // Enter that merely confirms an input method's candidate must not send anything
        if (event.isComposing) {
            return
        }
        const entries = this.history.entries()
        // in a multi-line text the arrows may move the caret instead of going through the history
        const input = this.input.nativeElement
        const browsesHistory = () => arrowBrowsesHistory(
            event.key === 'ArrowUp',
            this.text,
            input.selectionStart,
            input.selectionEnd,
            this.index !== -1 && this.text === entries[this.index],
        )
        switch (event.key) {
            case 'Enter':
                // Enter sends; Shift+Enter starts a new line
                if (event.shiftKey) {
                    return
                }
                event.preventDefault()
                this.send()
                break
            case 'ArrowUp':
                if (!browsesHistory()) {
                    return
                }
                event.preventDefault()
                if (entries.length) {
                    if (this.index === -1) {
                        this.draft = this.text
                    }
                    this.index = Math.min(this.index + 1, entries.length - 1)
                    this.text = entries[this.index]
                    this.caretToEnd()
                }
                break
            case 'ArrowDown':
                if (!browsesHistory()) {
                    return
                }
                event.preventDefault()
                if (this.index !== -1) {
                    this.index--
                    this.text = this.index === -1 ? this.draft : entries[this.index]
                    this.caretToEnd()
                }
                break
            case 'Escape':
                event.preventDefault()
                this.text = ''
                this.index = -1
                // hand the focus back to the terminal: it refuses to take it while an input has it
                this.input.nativeElement.blur()
                this.tab.frontend?.focus()
                break
        }
    }

    private caretToEnd (): void {
        setTimeout(() => {
            const input = this.input.nativeElement
            input.setSelectionRange(input.value.length, input.value.length)
            this.onInput()
        })
    }
}
