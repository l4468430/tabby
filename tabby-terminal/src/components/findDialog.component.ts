import { AfterViewInit, Component, ElementRef, EventEmitter, HostBinding, HostListener, Input, OnDestroy, OnInit, Output, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, BaseTabComponent, ConfigService, NotificationsService, SplitTabComponent, TranslateService } from 'tabby-core'

import { FindDirection, FindOptions, FindState, initialQuery, resultCounter, tabsToSearch } from '../find'
import { FindDialogPosition, draggedDialogPosition, loadDialogPosition, saveDialogPosition } from '../findDialogPosition'
import { FindDialogService } from '../findDialog.service'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { Frontend, SearchOptions, SearchState } from '../frontends/frontend'

let nextDialog = 0

/**
 * The "Find" dialog of a terminal tab, after Xshell's: what to find and the searches before it,
 * which way to go, case, regular expressions, going round, and whether the other tabs are looked
 * into as well. It is modal: the keyboard stays in it, and the terminal and the rest of the window
 * wait for it to be closed. That can be turned off, whereupon the terminal can keep being used
 * while it is open.
 *
 * The dialog can be dragged by its title bar to wherever it is in the way least, and stays there
 * between runs.
 */
@Component({
    selector: 'terminal-find-dialog',
    templateUrl: './findDialog.component.pug',
    styleUrls: ['./findDialog.component.scss'],
})
export class FindDialogComponent implements OnInit, AfterViewInit, OnDestroy {
    /** The tab whose terminal is searched */
    @Input() tab: BaseTerminalTabComponent<any>
    @Output() close = new EventEmitter<void>()

    /** Where the last search in this tab stands */
    state: FindState = { resultCount: 0 }

    /** The radio buttons of this dialog are a group of their own, apart from other tabs' dialogs */
    radioGroup = `find-${nextDialog++}`

    directions: { value: FindDirection, label: string }[] = [
        { value: 'down', label: 'Down' },
        { value: 'up', label: 'Up' },
    ]

    /** Where the dialog stands, once it was dragged; null where it opens by default */
    position: FindDialogPosition | null = null

    /** Whether the title bar is being dragged */
    dragging = false

    @ViewChild('input') input?: ElementRef<HTMLInputElement>

    /** Set once the dialog is on its way out, when the terminal is to take the focus after all */
    private closing = false
    /** Takes the pointer tracking of a drag down */
    private stopDrag: (() => void) | null = null

    constructor (
        public find: FindDialogService,
        public config: ConfigService,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private host: ElementRef<HTMLElement>,
    ) { }

    get options (): FindOptions {
        return this.config.store.terminal.searchOptions
    }

    get counter (): string {
        return resultCounter(this.state)
    }

    ngOnInit (): void {
        this.position = loadDialogPosition(window.localStorage, window.innerWidth, window.innerHeight)
        // A search that came from another tab goes on from where it stands, and keeps its text; a
        // fresh dialog starts out with what is selected in the terminal, else the last search.
        // Done here rather than once the view is there: what the view shows must not change behind
        // its back while the view is being checked for the first time.
        const handover = this.find.handover
        this.find.handover = null
        this.state = handover ?? { resultCount: 0 }
        if (!handover) {
            this.find.query = initialQuery(this.tab.frontend?.getSelection() ?? '', this.find.history)
        }
    }

    ngOnDestroy (): void {
        this.stopDrag?.()
    }

    /** Where the dialog is put: its left and top once it was dragged, else the default place from the style sheet */
    @HostBinding('style.left.px') get hostLeft (): number | null {
        return this.position?.left ?? null
    }

    @HostBinding('style.top.px') get hostTop (): number | null {
        return this.position?.top ?? null
    }

    /** The default place is measured from the right; a dragged dialog stands where it was put */
    @HostBinding('style.right') get hostRight (): string | null {
        return this.position ? 'auto' : null
    }

    /** The drag takes the pointer wherever it goes over the window, so the dialog follows it exactly */
    @HostBinding('class.dragging') get hostDragging (): boolean {
        return this.dragging
    }

    /**
     * Starts a drag of the dialog by its title bar. The close button is left out: it is a click
     * of its own, and must not move the dialog.
     */
    startDrag (event: MouseEvent): void {
        if (event.button !== 0) {
            return
        }
        if ((event.target as HTMLElement).closest('button, a, input')) {
            return
        }
        event.preventDefault()
        const host = this.host.nativeElement
        const rect = host.getBoundingClientRect()
        const start: FindDialogPosition = { left: rect.left, top: rect.top }
        const startX = event.clientX
        const startY = event.clientY
        const headerHeight = (host.querySelector('.find-dialog-header') ?? host).getBoundingClientRect().height
        this.dragging = true
        this.stopDrag?.()
        const onMove = (move: PointerEvent) => {
            this.position = draggedDialogPosition(
                start,
                move.clientX - startX,
                move.clientY - startY,
                window.innerWidth,
                window.innerHeight,
                rect.width,
                headerHeight,
            )
        }
        const onUp = () => {
            this.stopDrag?.()
            saveDialogPosition(window.localStorage, this.position ?? start)
        }
        this.stopDrag = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            this.stopDrag = null
            this.dragging = false
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
    }

    ngAfterViewInit (): void {
        this.focusInput()
    }

    /** Puts the focus in the text box, with the whole query selected so that typing replaces it */
    focusInput (): void {
        const input = this.input?.nativeElement
        if (!input) {
            return
        }
        input.focus()
        input.select()
        // The dialog slides in as it opens, and is hidden for an instant at the start of that, which
        // takes the selection away: once the animation has begun for good, the query is selected again.
        setTimeout(() => {
            if (document.activeElement === input) {
                input.select()
            }
        }, 0)
    }

    /** Puts the focus back in the text box with the caret where it stands, unlike `focusInput`, which selects the query */
    refocusInput (): void {
        this.input?.nativeElement.focus()
    }

    /**
     * Modal, the dialog keeps the keyboard: a focus that goes out of it, to the terminal above all,
     * comes back into its text box. The dialog of a tab that is not in front lets the focus go.
     */
    @HostListener('document:focusin', ['$event'])
    keepFocus (event: FocusEvent): void {
        if (!this.options.modal || this.closing || !this.tab.hasFocus) {
            return
        }
        if (!this.host.nativeElement.contains(event.target as Node)) {
            this.refocusInput()
        }
    }

    /** Modal, a click on a part of the dialog that takes no focus, its title above all, leaves the focus where it is */
    @HostListener('mousedown', ['$event'])
    keepFocusOnClick (event: MouseEvent): void {
        const takesFocus = (event.target as HTMLElement | null)?.closest('input, button, label, a, [tabindex]')
        if (this.options.modal && !takesFocus) {
            event.preventDefault()
        }
    }

    /** Modal, Escape closes the dialog from any of its controls, and Tab goes round inside the dialog */
    @HostListener('keydown', ['$event'])
    onDialogKeydown (event: KeyboardEvent): void {
        if (!this.options.modal || event.defaultPrevented) {
            return
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            this.cancel()
            return
        }
        const focusable = this.focusable()
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const leaving = event.shiftKey ? document.activeElement === first : document.activeElement === last
        if (event.key === 'Tab' && leaving) {
            event.preventDefault()
            // the focus stands on the control it leaves, so there is one to turn to
            const turning = event.shiftKey ? last : first
            turning.focus()
        }
    }

    saveOptions (): void {
        this.config.save()
    }

    useQuery (query: string): void {
        this.find.query = query
        this.input?.nativeElement.focus()
    }

    onKeydown (event: KeyboardEvent): void {
        // Enter that merely confirms an input method's candidate must not start a search
        if (event.isComposing) {
            return
        }
        if (event.key === 'Enter') {
            event.preventDefault()
            // Shift+Enter goes the other way than the one chosen
            const chosen = this.options.direction
            this.findNext(event.shiftKey ? (chosen === 'down' ? 'up' : 'down') : chosen)
        } else if (event.key === 'Escape') {
            event.preventDefault()
            this.cancel()
        }
    }

    /** "Find next": looks in this tab and, when asked to, in the other ones */
    findNext (direction: FindDirection = this.options.direction): void {
        const term = this.find.query.trim()
        const frontend = this.tab.frontend
        if (!term || !frontend) {
            return
        }
        this.find.remember(term)
        const searchOptions: SearchOptions = {
            regex: this.options.regex,
            caseSensitive: this.options.caseSensitive,
            wrapAround: this.options.wrapAround,
        }
        try {
            const local = this.searchIn(frontend, term, direction, searchOptions)
            if (local.resultCount && !local.noMore) {
                this.state = local
                return
            }
            if (this.options.allTabs) {
                const other = this.searchOtherTabs(term, direction, { ...searchOptions, wrapAround: true })
                if (other?.resultCount) {
                    this.state = other
                    return
                }
            }
            this.state = local
            this.notifications.notice(this.translate.instant(local.noMore ? _('No more matches') : _('Not found')))
        } catch {
            // a pattern that does not compile is the only thing expected to throw here
            this.notifications.notice(this.translate.instant(_('Invalid regular expression')))
        }
    }

    cancel (): void {
        this.closing = true
        this.close.emit()
        // The terminal does not take the focus away from an input of its own tab, this text box
        // included while the dialog is still on its way out: so the box lets go of it first.
        this.input?.nativeElement.blur()
        this.tab.frontend?.focus()
    }

    private searchIn (frontend: Frontend, term: string, direction: FindDirection, searchOptions: SearchOptions): SearchState {
        return direction === 'down' ? frontend.findNext(term, searchOptions) : frontend.findPrevious(term, searchOptions)
    }

    /** The controls of the dialog that take the focus and are on screen, in the order Tab goes through them */
    private focusable (): HTMLElement[] {
        return Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('input, button, [tabindex]'))
            .filter(element => !element.matches(':disabled') && element.tabIndex >= 0 && element.getClientRects().length > 0)
    }

    /** Looks for `term` in the other terminal tabs, in the order of `direction`; the first one that has it is selected */
    private searchOtherTabs (term: string, direction: FindDirection, searchOptions: SearchOptions): FindState | null {
        const isSearchable = (tab: BaseTabComponent): tab is BaseTerminalTabComponent<any> =>
            tab !== this.tab && tab instanceof BaseTerminalTabComponent && tab.frontendIsReady && !!tab.frontend
        const tabs = this.app.tabs.flatMap(tab => tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab])
        for (const other of tabsToSearch(tabs, this.tab, direction, isSearchable)) {
            const found = this.searchIn(other.frontend!, term, direction, searchOptions)
            if (found.resultCount) {
                // the dialog goes on in that tab, from where the search stands
                this.find.handover = found
                // what the tab bar selects is the split container a tab lives in, which then focuses the tab itself
                const container = other.parent
                if (container instanceof SplitTabComponent) {
                    container.focus(other)
                }
                this.app.selectTab(container ?? other)
                other.showSearchPanel = true
                return found
            }
        }
        return null
    }
}
