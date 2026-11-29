import { Component, ElementRef, HostBinding, Input, OnDestroy, OnInit, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, ConfigService, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { getSessionToolsConfig, SessionToolsConfig } from '../api'
import { ComposeHistory } from './composeHistory'
import { ComposeHistoryService } from './composeHistory.service'
import { SessionToolsService } from '../sessionTools.service'

/**
 * The compose bar under a terminal pane: type a line, send it to the session with Enter,
 * browse what was sent before with Up and Down.
 */
@Component({
    selector: 'session-tools-compose-bar',
    templateUrl: './composeBar.component.pug',
    styleUrls: ['./composeBar.component.scss'],
})
export class ComposeBarComponent implements OnInit, OnDestroy {
    @Input() tab: BaseTerminalTabComponent<any>
    @ViewChild('input') input: ElementRef<HTMLInputElement>

    cfg: SessionToolsConfig
    text = ''
    sendToAll = false
    history: ComposeHistory

    private index = -1
    private draft = ''

    constructor (
        config: ConfigService,
        private app: AppService,
        private tools: SessionToolsService,
        private historyService: ComposeHistoryService,
        private translate: TranslateService,
    ) {
        this.cfg = getSessionToolsConfig(config)
        this.history = historyService.historyFor({ id: '' })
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

    toggleLogging (): void {
        this.tools.toggleLogging(this.tab)
    }

    toggleSendToAll (): void {
        this.sendToAll = !this.sendToAll
    }

    get sendScopeTooltip (): string {
        return this.sendToAll
            ? this.translate.instant(_('Sending to all tabs - click to send to this pane only'))
            : this.translate.instant(_('Sending to this pane - click to send to all tabs'))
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
        const data = text + '\r'
        const targets = this.sendToAll ? this.allTerminalTabs() : [this.tab]
        for (const target of targets) {
            if (target.session?.open) {
                target.sendInput(data)
            }
        }
        this.history.add(text)
        this.text = ''
        this.index = -1
        this.draft = ''
    }

    onKeydown (event: KeyboardEvent): void {
        // Enter that merely confirms an input method's candidate must not send anything
        if (event.isComposing) {
            return
        }
        const entries = this.history.entries()
        switch (event.key) {
            case 'Enter':
                event.preventDefault()
                this.send()
                break
            case 'ArrowUp':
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
        })
    }

    private allTerminalTabs (): BaseTerminalTabComponent<any>[] {
        return (this.app.tabs.map(tab => {
            if (tab instanceof BaseTerminalTabComponent) {
                return [tab]
            } else if (tab instanceof SplitTabComponent) {
                return tab.getAllTabs().filter(x => x instanceof BaseTerminalTabComponent)
            }
            return []
        }) as BaseTerminalTabComponent<any>[][]).flat()
    }
}
