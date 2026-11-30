import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { AppService, BaseTabComponent, ConfigService, NotificationsService, SplitTabComponent, TranslateService } from 'tabby-core'

import { FindDirection, FindOptions, FindState, initialQuery, pastLastResult, resultCounter, tabsToSearch } from '../find'
import { FindDialogService } from '../findDialog.service'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { Frontend, SearchOptions } from '../frontends/frontend'

let nextDialog = 0

/**
 * The "Find" dialog of a terminal tab, after Xshell's: what to find and the searches before it,
 * which way to go, case, regular expressions, going round, and whether the other tabs are looked
 * into as well. The terminal can keep being used while it is open.
 */
@Component({
    selector: 'terminal-find-dialog',
    templateUrl: './findDialog.component.pug',
    styleUrls: ['./findDialog.component.scss'],
})
export class FindDialogComponent implements OnInit, AfterViewInit {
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

    @ViewChild('input') input?: ElementRef<HTMLInputElement>

    constructor (
        public find: FindDialogService,
        public config: ConfigService,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    get options (): FindOptions {
        return this.config.store.terminal.searchOptions
    }

    get counter (): string {
        return resultCounter(this.state)
    }

    ngOnInit (): void {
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
        const searchOptions: SearchOptions = { regex: this.options.regex, caseSensitive: this.options.caseSensitive }
        try {
            let found: FindState | null = null
            // without going round, a search from the last result would only come back to the first one
            if (this.options.wrapAround || !pastLastResult(direction, this.state)) {
                found = this.searchIn(frontend, term, direction, searchOptions)
            }
            if (!found?.resultCount && this.options.allTabs) {
                found = this.searchOtherTabs(term, direction, searchOptions)
            }
            if (found?.resultCount) {
                this.state = found
                return
            }
            // nothing was found here; where the search stood is kept when it was not moved at all
            this.state = found ?? this.state
            this.notifications.notice(this.translate.instant(pastLastResult(direction, this.state) ? _('No more matches') : _('Not found')))
        } catch {
            // a pattern that does not compile is the only thing expected to throw here
            this.notifications.notice(this.translate.instant(_('Invalid regular expression')))
        }
    }

    cancel (): void {
        this.close.emit()
        // The terminal does not take the focus away from an input of its own tab, this text box
        // included while the dialog is still on its way out: so the box lets go of it first.
        this.input?.nativeElement.blur()
        this.tab.frontend?.focus()
    }

    private searchIn (frontend: Frontend, term: string, direction: FindDirection, searchOptions: SearchOptions): FindState {
        return direction === 'down' ? frontend.findNext(term, searchOptions) : frontend.findPrevious(term, searchOptions)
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
