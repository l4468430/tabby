import { Component, ElementRef, Inject, Injector, Input, AfterViewInit, OnDestroy, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import * as path from 'path'
import {
    BaseTabComponent,
    Logger,
    LogService,
    NotificationsService,
    PlatformService,
    TranslateService,
} from 'tabby-core'
import { BaseTerminalProfile, BaseTerminalTabComponent, FindDialogComponent, XTermFrontend } from 'tabby-terminal'

import { FileTailer } from './fileTailer'
import { LOG_VIEWER_SOURCE, LogViewerSource } from './logViewerSource'

/** How much of a log is shown when the viewer opens; the rest is one click away */
const INITIAL_TAIL_BYTES = 1024 * 1024
const POLL_INTERVAL = 500
/** How many chunks one poll may write, so that catching up does not block the UI for long */
const MAX_CHUNKS_PER_POLL = 8

/** The stand-in profile the terminal frontend is configured with: the global terminal look */
const VIEWER_PROFILE = {
    type: 'session-tools-log-viewer',
    name: 'Log',
    options: {},
    terminalColorScheme: null,
} as unknown as BaseTerminalProfile

/** Log text for the terminal: lines end with a carriage return and a line feed there */
const forTerminal = (text: string): string => text.replace(/\r?\n/g, '\r\n')

/**
 * Shows a session log in a tab: the last part of the file at first, then everything that is
 * appended to it, with search. When the log moves on to another file, the viewer follows.
 */
@Component({
    selector: 'session-tools-log-viewer',
    templateUrl: './logViewerTab.component.pug',
    styleUrls: ['./logViewerTab.component.scss'],
})
export class LogViewerTabComponent extends BaseTabComponent implements AfterViewInit, OnDestroy {
    static readonly TAB_TYPE = 'session-tools:log-viewer'

    enableGlobalHotkey = true

    /** The terminal tab whose log is shown; the viewer follows it across reconnects and rotation */
    @Input() source: BaseTerminalTabComponent<any>|null = null

    /** A log file to show as it is, when the viewer does not follow a session */
    @Input() filePath: string|null = null

    frontend: XTermFrontend|null = null
    showSearchPanel = false
    ready = false

    @ViewChild('content') content?: ElementRef<HTMLElement>
    @ViewChild('findDialog') findDialog?: FindDialogComponent

    private tailer: FileTailer|null = null
    /** The file whose content is in the terminal right now */
    private loadedFile: string|null = null
    /** Bytes at the start of the file that are not shown */
    private skippedBytes = 0
    private timer: ReturnType<typeof setInterval>|null = null
    private reading = false
    private missingReported = false
    private logger: Logger

    constructor (
        private injector: Injector,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        @Inject(LOG_VIEWER_SOURCE) private tools: LogViewerSource,
        log: LogService,
    ) {
        super(injector)
        this.logger = log.create('session-tools:log-viewer')
        this.icon = require('../icons/file-lines.svg')
        this.updateTitle()
        // the tab can be focused before its view exists, so listen from the start
        this.subscribeUntilDestroyed(this.focused$, () => this.attachIfReady())
    }

    /** The file to show right now: the one given, or the one the session is recorded to */
    get currentFile (): string|null {
        return this.filePath ?? (this.source ? this.tools.getLogFilePath(this.source) : null)
    }

    get shownFileName (): string|null {
        return this.loadedFile ? path.basename(this.loadedFile) : null
    }

    /** The file whose content is in the terminal right now, if any */
    get shownFile (): string|null {
        return this.currentFile
    }

    /** The last file the viewer loaded, which it keeps showing once the session is gone */
    get displayedFile (): string|null {
        return this.loadedFile
    }

    ngAfterViewInit (): void {
        document.addEventListener('keydown', this.onKeydown, true)
        this.attachIfReady()
        // recording started or stopped, or the log moved on to another file
        this.subscribeUntilDestroyed(this.tools.loggingChanged$, tab => {
            if (tab === this.source) {
                this.updateTitle()
                this.poll().catch(() => null)
            }
        })
    }

    ngOnDestroy (): void {
        document.removeEventListener('keydown', this.onKeydown, true)
        if (this.timer !== null) {
            clearInterval(this.timer)
            this.timer = null
        }
        if (this.frontend && this.content) {
            this.frontend.detach(this.content.nativeElement)
        }
        this.frontend?.destroy()
        this.frontend = null
    }

    /** Opens the find dialog over the log; open already, it is back in its text box */
    openFindDialog (): void {
        this.showSearchPanel = true
        this.findDialog?.focusInput()
    }

    /**
     * Closes the find dialog. Its highlights go with it when asked for; otherwise they stay, painted
     * anew on the rows in view as the log grows, until the next search.
     */
    closeFindDialog (): void {
        this.showSearchPanel = false
        if (this.frontend && this.config.store.terminal.searchOptions.clearHighlightsOnClose) {
            this.frontend.cancelSearch()
        }
    }

    /**
     * Ctrl+F opens the find dialog, from the viewer's terminal and from the dialog's own text box
     * alike. It is listened for in the capture phase, before anything else can have the key: the
     * terminal takes a key typed into it and stops it from going further, and the browser has a
     * find of its own. Added by hand: as a host listener on the document the capture phase did
     * not take effect here.
     */
    private readonly onKeydown = (event: KeyboardEvent): void => {
        if (!this.hasFocus) {
            return
        }
        if (event.ctrlKey && event.key.toLowerCase() === 'f' && !event.shiftKey && !event.altKey) {
            // pressed in the dialog's own text box too: it goes back there rather than closing it
            event.preventDefault()
            event.stopPropagation()
            this.openFindDialog()
        }
    }

    scrollToEnd (): void {
        this.frontend?.scrollToBottom()
    }

    /** Shows the file from its first line */
    loadWholeFile (): void {
        this.reload(0)
    }

    openExternally (): void {
        if (this.loadedFile) {
            this.platform.openPath(this.loadedFile)
        }
    }

    /** Like terminal tabs, the terminal is set up once the tab is first looked at */
    private attachIfReady (): void {
        if (!this.content || this.frontend) {
            return
        }
        this.attach().catch(error => {
            this.logger.error('Cannot show the log', error)
            this.notifications.error(this.translate.instant(_('Cannot show the log')), String(error))
        })
    }

    private async attach (): Promise<void> {
        if (this.frontend) {
            return
        }
        const frontend = new XTermFrontend(this.injector)
        this.frontend = frontend
        await frontend.attach(this.content!.nativeElement, VIEWER_PROFILE)
        frontend.configure(VIEWER_PROFILE)
        // logs are read, not typed into: more room for them than a terminal needs
        frontend.xterm.options.scrollback = Math.max(this.config.store.terminal.scrollbackLines, 50_000)
        frontend.xterm.options.cursorBlink = false
        this.ready = true
        await this.poll()
        this.timer = setInterval(() => this.poll().catch(() => null), POLL_INTERVAL)
    }

    /** Writes what was appended to the log since the last look; switches files when the log moved on */
    private async poll (): Promise<void> {
        const frontend = this.frontend
        if (!frontend || this.reading) {
            return
        }
        const file = this.currentFile
        if (!file) {
            this.noteMissing()
            return
        }
        if (file !== this.loadedFile) {
            this.loadedFile = file
            this.missingReported = false
            this.tailer = new FileTailer(file)
            this.tailer.reset(INITIAL_TAIL_BYTES)
            this.skippedBytes = this.tailer.position
            this.updateTitle()
        }
        const tailer = this.tailer
        if (!tailer) {
            return
        }
        this.reading = true
        try {
            let text = tailer.read()
            if (text === null) {
                this.noteMissing()
                return
            }
            // back again, maybe after recording was stopped and restarted on the same file
            this.missingReported = false
            if (this.skippedBytes) {
                const skipped = Math.round(this.skippedBytes / 1024)
                this.skippedBytes = 0
                await frontend.write(`\x1b[90m${forTerminal(this.translate.instant(_('The first {kilobytes} KB are not shown. Load the whole file to see them.'), { kilobytes: skipped }))}\x1b[0m\r\n`)
            }
            for (let chunk = 0; text && chunk < MAX_CHUNKS_PER_POLL; chunk++) {
                await frontend.write(forTerminal(text))
                // a full chunk means there may be more; the rest comes in the next poll
                text = tailer.pending ? tailer.read() : ''
            }
            if (text === null) {
                this.noteMissing()
            }
        } finally {
            this.reading = false
        }
    }

    private async reload (tailBytes: number): Promise<void> {
        const frontend = this.frontend
        if (!frontend || !this.tailer) {
            return
        }
        this.reading = true
        try {
            frontend.xterm.reset()
            frontend.clear()
            this.tailer.reset(tailBytes)
            this.skippedBytes = this.tailer.position
            this.missingReported = false
        } finally {
            this.reading = false
        }
        await this.poll()
    }

    /** Says so once when there is no file right now; what was shown stays, and the file's return is picked up */
    private noteMissing (): void {
        if (this.missingReported || !this.frontend) {
            return
        }
        this.missingReported = true
        this.updateTitle()
        this.frontend.write(forTerminal(`\x1b[90m${this.translate.instant(this.source ? _('This session is not being recorded') : _('This log file does not exist'))}\x1b[0m\r\n`)).catch(() => null)
    }

    private updateTitle (): void {
        const name = this.source?.profile.name ?? (this.filePath ? path.basename(this.filePath) : '')
        this.setTitle(this.translate.instant(_('Session log')) + (name ? `: ${name}` : ''))
    }
}
