import { Injector } from '@angular/core'
import { Observable, Subject, AsyncSubject, ReplaySubject, BehaviorSubject } from 'rxjs'
import { BaseTerminalProfile, ResizeEvent } from '../api/interfaces'

export interface SearchOptions {
    regex?: boolean
    wholeWord?: boolean
    caseSensitive?: boolean
    incremental?: true
    /** Whether searching past the end wraps around to the other end (default: true) */
    wrapAround?: boolean
}

/** Where a search stands, as the frontend reports it to the find dialog */
export interface SearchState {
    resultIndex?: number
    resultCount: number
    /** Whether more matches were found than are kept */
    capped?: boolean
    /** True when matches exist in the buffer but none remain in the searched direction without wrapping */
    noMore?: boolean
}

/** A completion shown in gray after the cursor, the way Fish and Warp show what was typed before */
export interface InlineSuggestion {
    /** The rest of the command, after what is typed */
    text: string
    /** Sends the text to the session when the user takes the suggestion with → or End */
    accept: () => void
}

/**
 * Extend to add support for a different VT frontend implementation
 */
export abstract class Frontend {
    enableResizing = true
    protected ready = new AsyncSubject<void>()
    protected title = new ReplaySubject<string>(1)
    protected alternateScreenActive = new BehaviorSubject<boolean>(false)
    protected mouseEvent = new Subject<MouseEvent>()
    protected bell = new Subject<void>()
    protected contentUpdated = new Subject<void>()
    protected input = new Subject<Buffer>()
    /** Whether what is being sent on input$ is the user's own; set while it is sent, and read then */
    protected inputIsFromUser = false
    protected newRowsBelow = new Subject<number>()
    protected resize = new ReplaySubject<ResizeEvent>(1)
    protected dragOver = new Subject<DragEvent>()
    protected drop = new Subject<DragEvent>()
    protected destroyed = new Subject<void>()

    get ready$ (): Observable<void> { return this.ready }
    get title$ (): Observable<string> { return this.title }
    get alternateScreenActive$ (): Observable<boolean> { return this.alternateScreenActive }
    get mouseEvent$ (): Observable<MouseEvent> { return this.mouseEvent }
    get bell$ (): Observable<void> { return this.bell }
    get contentUpdated$ (): Observable<void> { return this.contentUpdated }
    get input$ (): Observable<Buffer> { return this.input }
    /**
     * Whether what goes out on input$ is the user's own, typed or pasted. The terminal sends its
     * answers to a program the same way, and those are not: it says where its cursor is whenever a
     * shell asks, as one does when its window is made another size.
     */
    get inputFromUser (): boolean { return this.inputIsFromUser }
    /**
     * The rows output has put below the view since the view was last scrolled back, each time that
     * changes; 0 once the view is at the bottom again.
     */
    get newRowsBelow$ (): Observable<number> { return this.newRowsBelow }
    get resize$ (): Observable<ResizeEvent> { return this.resize }
    get dragOver$ (): Observable<DragEvent> { return this.dragOver }
    get drop$ (): Observable<DragEvent> { return this.drop }
    get destroyed$ (): Observable<void> { return this.destroyed }

    constructor (protected injector: Injector) { }

    destroy (): void {
        this.destroyed.next()
        for (const o of [
            this.ready,
            this.title,
            this.alternateScreenActive,
            this.mouseEvent,
            this.bell,
            this.contentUpdated,
            this.input,
            this.newRowsBelow,
            this.resize,
            this.dragOver,
            this.drop,
            this.destroyed,
        ]) {
            o.complete()
        }
    }

    abstract attach (host: HTMLElement, profile: BaseTerminalProfile): Promise<void>
    detach (host: HTMLElement): void { } // eslint-disable-line

    abstract getSelection (): string
    abstract copySelection (): void
    abstract selectAll (): void
    abstract clearSelection (): void
    abstract focus (): void
    abstract write (data: string): Promise<void>
    /**
     * Has `work` run between two writings: once all given to the terminal before it is on it, and
     * before all given to it after. What is given to the terminal is written to it a moment later,
     * one giving after another, and `work` runs in the turn of the giving before it, so that what
     * it gives the terminal is written in that turn too: as a rule, nothing of what `work` undoes
     * shows in between. Goes on once `work` was run, or was given up on.
     */
    abstract betweenWrites (work: () => void): Promise<void>
    abstract clear (): void
    abstract visualBell (): void

    abstract scrollToTop (): void
    abstract scrollLines (amount: number): void
    abstract scrollPages (pages: number): void
    abstract scrollToBottom (): void

    abstract configure (profile: BaseTerminalProfile): void
    abstract setZoom (zoom: number): void

    abstract findNext (term: string, searchOptions?: SearchOptions): SearchState
    abstract findPrevious (term: string, searchOptions?: SearchOptions): SearchState
    /** Shows where `term` is found and says how often, without going to a match: for a search as its text is typed */
    abstract highlightMatches (term: string, searchOptions?: SearchOptions): SearchState
    abstract cancelSearch (): void

    abstract saveState (): any
    abstract restoreState (state: string): void

    abstract supportsBracketedPaste (): boolean
    abstract isAlternateScreenActive (): boolean

    /** Whether the running application has asked for mouse events */
    isMouseTrackingActive (): boolean {
        return false
    }

    /**
     * Reset terminal modes (mouse tracking, bracketed paste, cursor visibility, etc.)
     * Called on session reconnection to prevent stale modes from leaking
     */
    resetTerminalModes (): void { } // eslint-disable-line
}
