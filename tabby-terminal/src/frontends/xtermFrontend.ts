import deepEqual from 'deep-equal'
import { BehaviorSubject, filter, firstValueFrom, fromEvent, takeUntil } from 'rxjs'
import { Injector } from '@angular/core'
import {
    ConfigService, getCSSFontFamily, getWindows10Build, HostAppService, HotkeysService, isWindowsBuild,
    Platform, PlatformService, TerminalColorScheme, ThemesService,
    WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_REFLOW_SUPPORTED,
} from 'tabby-core'
import { Frontend, InlineSuggestion, SearchOptions, SearchState } from './frontend'
import { Terminal, IDecoration, IMarker, ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { LigaturesAddon } from '@xterm/addon-ligatures'
import { WebglAddon } from '@xterm/addon-webgl'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ImageAddon } from '@xterm/addon-image'
import { BaseTerminalProfile } from '../api/interfaces'
import { getXtermBackgroundColor } from '../helpers'
import { generatePalette } from '../generatePalette'
import { highlightRuns, lineMatches, nextMatchIndex, previousMatchIndex, rowGroups, scanRows, searchPattern, type SearchMatch, type SearchMatchPart, type SearchPosition, type SearchSelection } from '../search'
import { disposeWebglAddon } from './webglAddon'
import './xterm.css'

/** How text found in the terminal is shown: in yellow with black text, the current match in blue with white */
const SEARCH_MATCH = { background: '#ffdd57', foreground: '#000000', overviewRuler: '#ffdd57' }
const SEARCH_ACTIVE_MATCH = { background: '#2f7cf6', foreground: '#ffffff', overviewRuler: '#2f7cf6' }

/** At most this many rows of the buffer have their matches marked in the overview ruler, from the top */
const RULER_ROWS = 1000

/**
 * At most this many pieces of the matches are painted on the rows in view at once. Each is an
 * element of the page, made anew when a row is scrolled to or written on: a text found on every
 * other word fills a screen with thousands of them, and the terminal all but stands still while
 * output keeps coming in. Past this many, each row is painted as one piece.
 */
const MAX_PAINTED_RUNS = 1000

/** Where a painted piece of a match is: its row, the column it starts at, and how many columns it takes */
const paintedAt = (row: number, col: number | undefined, width: number | undefined): string => `${row}:${col}:${width}`

/** A piece of a match painted on a row in view: what shows it, the row it is on as long as that row is, and the columns it takes */
interface ViewportPiece {
    marker: IMarker
    decoration: IDecoration
    col: number
    width: number
}

const COLOR_NAMES = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
]

// Fcitx5 applies Chinese punctuation during the browser's default text-input
// processing. If xterm handles these keys on keydown, it calls preventDefault()
// before Fcitx5 can emit the converted keypress/input event.
const LINUX_IME_TEXT_KEY_CODES = new Set([
    'Backquote',
    'Backslash',
    'BracketLeft',
    'BracketRight',
    'Comma',
    'Period',
    'Quote',
    'Semicolon',
    'Slash',
])

function isIMETextKey (event: KeyboardEvent): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey) {
        return false
    }
    return LINUX_IME_TEXT_KEY_CODES.has(event.code) || event.code === 'Space' && event.shiftKey
}

// How many times to recreate the WebGL renderer after a lost GPU context
// before giving up and letting xterm fall back to its DOM renderer.
const MAX_WEBGL_RECOVERY_ATTEMPTS = 3

class FlowControl {
    private blocked = false
    private blocked$ = new BehaviorSubject<boolean>(false)
    private pendingCallbacks = 0
    private lowWatermark = 5
    private highWatermark = 10
    private bytesWritten = 0
    private bytesThreshold = 1024 * 128

    constructor (private xterm: Terminal) { }

    async write (data: string) {
        if (this.blocked) {
            await firstValueFrom(this.blocked$.pipe(filter(x => !x)))
        }
        this.bytesWritten += data.length
        if (this.bytesWritten > this.bytesThreshold) {
            this.pendingCallbacks++
            this.bytesWritten = 0
            if (!this.blocked && this.pendingCallbacks > this.highWatermark) {
                this.blocked = true
                this.blocked$.next(true)
            }
            this.xterm.write(data, () => {
                this.pendingCallbacks--
                if (this.blocked && this.pendingCallbacks < this.lowWatermark) {
                    this.blocked = false
                    this.blocked$.next(false)
                }
            })
        } else {
            this.xterm.write(data)
        }
    }
}

/** @hidden */
export class XTermFrontend extends Frontend {
    enableResizing = true
    xterm: Terminal
    protected xtermCore: any
    protected enableWebGL = false
    private element?: HTMLElement
    private configuredFontSize = 0
    private configuredLinePadding = 0
    private zoom = 0
    private resizeHandler: () => void
    private configuredTheme: ITheme = {}
    private copyOnSelect = false
    private preventNextOnSelectionChangeEvent = false
    /** The matches of the last search, from the top of the buffer, and which of them is the current one */
    private searchMatches: SearchMatch[] = []
    private searchIndex = -1
    /** Whether more matches were found than are kept */
    private searchCapped = false
    /** What the matches were made for: the text and the options, and the state of the terminal at the time */
    private searchKey = ''
    private searchedVersion = -1
    /** Counts what was written to the terminal: a list of matches is worth what it was made for */
    private contentVersion = 0
    /** The text of the last search, to know whether a search goes on with it */
    private lastSearchedTerm?: string
    private activeMarker: IMarker | null = null
    private activeDecoration: IDecoration | null = null
    /** The current match on the rows it carries over to, when it is wrapped over more than one */
    private activeExtraMarkers: IMarker[] = []
    private activeExtraDecorations: IDecoration[] = []
    /** The match the search last landed on, as it was when it landed: with its marker it says where it is now */
    private activeMatch: SearchMatch | null = null
    /** While the search itself selects or stops selecting, which is no selection made by hand */
    private selectingByTheSearch = false
    /**
     * Whether the selection was made by hand since the search last landed on a match: it is then
     * where the user wants the search to go on from. The selection alone cannot be taken for where
     * the search left it: xterm keeps it where it was when rows leave a buffer that is full, with
     * other text under it, and says nothing.
     */
    private selectionByHand = false
    /** Marks in the overview ruler, one for each row with a match, from the top of the buffer */
    private rulerMarkers: IMarker[] = []
    private rulerDecorations: IDecoration[] = []
    /** The last search, whose matches are painted over the rows of the terminal that are in view */
    private viewportSearch: { term: string, options?: SearchOptions } | null = null
    /** The matches of the last search painted on the rows in view, each with the columns it takes */
    private viewportPieces: ViewportPiece[] = []
    private viewportRepaintTimer: ReturnType<typeof setTimeout> | null = null
    /** The completion shown after the cursor, if any */
    private suggestion: InlineSuggestion | null = null
    private suggestionElement: HTMLElement | null = null
    private fitAddon = new FitAddon()
    private serializeAddon = new SerializeAddon()
    private ligaturesAddon?: LigaturesAddon
    private webGLAddon?: WebglAddon
    private opened = false
    private resizeObserver?: any
    private hostEventHandlers?: {
        wheel: (event: WheelEvent) => void
        dragOver: (event: Event) => void
        drop: (event: Event) => void
        mousedown: (event: Event) => void
        mouseup: (event: Event) => void
        rightButtonCapture: (event: Event) => void
        mousewheel: (event: Event) => void
        contextmenu: (event: Event) => void
    }

    private resizeTimeout?: ReturnType<typeof setTimeout>
    private resizeAnimationFrame?: number
    private resizePending = false
    private disposed = false
    private flowControl: FlowControl
    private pinnedToBottom = true
    /** The frame on which the pin is next read off the view, if one is waited for */
    private pinnedStateFrame?: number
    /** Whether the terminal announced what it sends next as the user's own input */
    private userInputAnnounced = false
    /** Rows output has put below the view since it was last at the bottom */
    private unseenRows = 0
    /** The frame on which that count is next passed on, when rows came since the last one was */
    private unseenRowsFrame?: number
    private pendingRendererRecovery = false
    private rendererRecoveryAttempts = 0

    private configService: ConfigService
    private hotkeysService: HotkeysService
    private platformService: PlatformService
    private hostApp: HostAppService
    private themes: ThemesService

    private isAttachActive (): boolean {
        return !this.disposed && this.opened
    }

    constructor (injector: Injector) {
        super(injector)
        this.configService = injector.get(ConfigService)
        this.hotkeysService = injector.get(HotkeysService)
        this.platformService = injector.get(PlatformService)
        this.hostApp = injector.get(HostAppService)
        this.themes = injector.get(ThemesService)

        this.xterm = new Terminal({
            allowTransparency: true,
            allowProposedApi: true,
            overviewRuler: { width: 8 },
            windowsPty: process.platform === 'win32' ? {
                backend: this.configService.store.terminal.useConPTY ? 'conpty' : 'winpty',
                buildNumber: this.configService.store.terminal.useConPTY && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)
                    ? WIN_BUILD_CONPTY_REFLOW_SUPPORTED
                    : getWindows10Build(),
            } : undefined,
        })
        this.flowControl = new FlowControl(this.xterm)
        this.xtermCore = this.xterm['_core']

        // xterm.js#6054 does this in _keyDown itself. Keep the workaround at
        // that boundary so Shift cannot overwrite a previous keydown's state.
        const oldKeyDown = this.xtermCore._keyDown.bind(this.xtermCore)
        this.xtermCore._keyDown = (event: KeyboardEvent) => {
            if (this.hostApp.platform !== Platform.Windows || event.key !== 'Shift' && event.keyCode !== 16) {
                return oldKeyDown(event)
            }

            // Sogou can commit preedit text when Shift switches to English.
            // Preserve the existing value so Shift itself does not arm
            // xterm's input fallback guard.
            const keyDownSeen = this.xtermCore._keyDownSeen
            const result = oldKeyDown(event)
            this.xtermCore._keyDownSeen = keyDownSeen
            return result
        }

        // The terminal tells what the user typed or pasted from what it answers a program on its own,
        // and sends both by onData: the first it announces as it sends it.
        this.xtermCore.coreService.onUserInput(() => { this.userInputAnnounced = true })
        this.xterm.onBinary(data => {
            this.sendInput(Buffer.from(data, 'binary'), true)
        })
        this.xterm.onData(data => {
            const fromUser = this.userInputAnnounced
            this.userInputAnnounced = false
            this.sendInput(Buffer.from(data, 'utf-8'), fromUser)
        })
        this.xterm.onResize(({ cols, rows }) => {
            this.resize.next({ rows, columns: cols })
        })
        this.xterm.onTitleChange(title => {
            this.title.next(title)
        })
        this.xterm.onSelectionChange(() => {
            if (!this.selectingByTheSearch) {
                this.selectionByHand = true
            }
            if (this.getSelection()) {
                if (this.copyOnSelect && !this.preventNextOnSelectionChangeEvent) {
                    this.copySelection()
                }
                this.preventNextOnSelectionChangeEvent = false
            }
        })
        this.xterm.onBell(() => {
            this.bell.next()
        })

        this.xterm.loadAddon(this.fitAddon)
        this.xterm.loadAddon(this.serializeAddon)
        this.xterm.loadAddon(new Unicode11Addon())
        this.xterm.unicode.activeVersion = '11'

        if (this.configService.store.terminal.sixel) {
            this.xterm.loadAddon(new ImageAddon())
        }

        const keyboardEventHandler = (name: string, event: KeyboardEvent) => {
            if (this.isAlternateScreenActive()) {
                let modifiers = 0
                modifiers += event.ctrlKey ? 1 : 0
                modifiers += event.altKey ? 1 : 0
                modifiers += event.shiftKey ? 1 : 0
                modifiers += event.metaKey ? 1 : 0
                if (event.key.startsWith('Arrow') && modifiers === 1) {
                    return true
                }
            }

            // Ctrl-/
            if (event.type === 'keydown' && event.key === '/' && event.ctrlKey) {
                this.sendInput(Buffer.from('\u001f', 'binary'), true)
                return false
            }

            // Ctrl-@
            if (event.type === 'keydown' && event.key === '@' && event.ctrlKey) {
                this.sendInput(Buffer.from('\u0000', 'binary'), true)
                return false
            }

            this.hotkeysService.pushKeyEvent(name, event)

            let ret = true
            if (this.hotkeysService.matchActiveHotkey(true) !== null) {
                event.stopPropagation()
                event.preventDefault()
                ret = false
            }
            return ret
        }

        this.xterm.attachCustomKeyEventHandler((event: KeyboardEvent) => {
            // A suggestion on show is taken with → or End. Before all else: the End key is a hotkey
            // otherwise, and a hotkey claims the key for xterm.
            if (
                this.suggestion && event.type === 'keydown' && !event.isComposing &&
                !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
                (event.key === 'ArrowRight' || event.key === 'End')
            ) {
                event.preventDefault()
                event.stopPropagation()
                this.suggestion.accept()
                return false
            }
            if (this.hostApp.platform !== Platform.Web) {
                if (
                    event.getModifierState('Meta') && event.key.toLowerCase() === 'v' ||
                    event.key === 'Insert' && event.shiftKey
                ) {
                    event.preventDefault()
                    return false
                }
            }
            if (event.getModifierState('Meta') && event.key.startsWith('Arrow')) {
                return false
            }

            // xterm calls this handler for keypress and keyup too, so pass the real
            // event type - labelling them all as keydown makes the hotkey service
            // match the same keystroke several times.
            const handled = keyboardEventHandler(event.type, event)
            if (!handled) {
                // a hotkey claimed the event and already cancelled it
                return false
            }

            // xterm 6 sends Alt+Left/Right as ESC[1;3D/C, which shells don't bind by default.
            // Keep xterm 5's word-jump sequences.
            if (
                event.type === 'keydown' && event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
                (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            ) {
                const left = event.key === 'ArrowLeft'
                const seq = this.hostApp.platform === Platform.macOS ? left ? '\x1bb' : '\x1bf' : left ? '\x1b[1;5D' : '\x1b[1;5C'
                this.sendInput(Buffer.from(seq, 'binary'), true)
                return false
            }

            if (event.type === 'keydown' && this.hostApp.platform === Platform.Linux && isIMETextKey(event)) {
                // Returning false keeps xterm from sending/cancelling keydown.
                // The resulting keypress/input event contains either the IME
                // commit string or the original character when IME is inactive.
                return false
            }

            return handled
        })

        this.xtermCore._scrollToBottom = this.xtermCore.scrollToBottom.bind(this.xtermCore)
        this.xtermCore.scrollToBottom = () => null

        // Every scroll reports the position it leaves the view at, whatever brought it about: lines
        // newly printed, a turn of the wheel, the scrollbar dragged, Shift+PageUp, a selection carried
        // past the edge of the screen. So the pin is read off each one. A listener for the wheel and
        // the hotkeys alone left it as it was after any other scroll: the view dragged up the
        // scrollbar stayed pinned in the terminal's mind, and the next output pulled it back down.
        this.xterm.onScroll(() => this.followScroll())

        // Every row that output scrolls in goes by the buffer service's scroll: a line printed, a line
        // wrapped past the edge of the screen, a line fed at the bottom of a margin. Away from the
        // bottom, each is a row the user has not seen yet, counted for the notice that says so. What
        // a change of the screen's size moves does not go by here.
        const scroll = this.xtermCore._bufferService.scroll.bind(this.xtermCore._bufferService)
        this.xtermCore._bufferService.scroll = (erasedAttr: unknown, willAttributeBeApplied?: boolean) => {
            scroll(erasedAttr, willAttributeBeApplied)
            if (!this.pinnedToBottom && this.xterm.buffer.active.type === 'normal') {
                this.unseenRows++
                if (this.unseenRowsFrame === undefined) {
                    this.unseenRowsFrame = requestAnimationFrame(() => {
                        this.unseenRowsFrame = undefined
                        this.newRowsBelow.next(this.unseenRows)
                    })
                }
            }
        }

        const doResize = () => {
            try {
                if (this.xterm.element && getComputedStyle(this.xterm.element).getPropertyValue('height') !== 'auto') {
                    const savedPinned = this.pinnedToBottom
                    const savedViewportY = this.xterm.buffer.active.viewportY
                    const savedLength = this.xterm.buffer.active.length

                    this.fitAddon.fit()
                    // xterm only re-syncs the scroll area when cols/rows change, not cell size
                    this.xtermCore._viewport?.queueSync()

                    if (savedPinned) {
                        this.xtermCore._scrollToBottom()
                    } else {
                        // Bring the view back to the text it showed. The row is set outright, in the
                        // scroll area and in the terminal: the fit leaves the scroll area where it
                        // stood and shifts the terminal's row by as many rows as the screen grew or
                        // shrank, so a scroll counted from the scroll area would count that twice and
                        // land rows short of the text that was being read. With the buffer full and
                        // the screen made shorter, rows are let go at the top and all behind them move
                        // up by as many.
                        const buffer = this.xterm.buffer.active
                        const letGo = Math.max(0, savedLength - (this.xterm.options.scrollback ?? 0) - this.xterm.rows)
                        const targetY = Math.max(0, Math.min(savedViewportY - letGo, buffer.baseY))
                        if (this.xtermCore._viewport) {
                            this.xtermCore._viewport.scrollToLine(targetY, true)
                            if (buffer.viewportY !== targetY) {
                                this.xtermCore._bufferService.scrollLines(targetY - buffer.viewportY)
                            }
                        } else {
                            this.xterm.scrollToLine(targetY)
                        }
                    }

                    // fitAddon.fit() resizes the renderer's drawing buffer,
                    // which blanks it synchronously, but xterm only repaints on
                    // the next animation frame — leaving one blank frame that
                    // reads as flicker during a window drag. Force the repaint
                    // now (after scrolling settles) to close that gap.
                    this.xtermCore._renderService?._renderRows(0, this.xterm.rows - 1)
                }
            } catch (e) {
                // tends to throw when element wasn't shown yet
                console.warn('Could not resize xterm', e)
            }
        }

        // Rate-limit reflows during a window drag. The window 'resize' event and
        // the ResizeObserver fire many times per frame; each reflow resizes the
        // renderer's drawing buffer and re-uploads the glyph atlas texture. At
        // full frame rate a fast drag issues reflows faster than the GPU can
        // finish one, so frames composite with the text not yet repainted —
        // visible as a flicker that only shows up when dragging quickly (slow
        // drags leave enough time between reflows). Capping the reflow rate and
        // always running a trailing fit keeps the final size correct without
        // outrunning the renderer. Tune RESIZE_MIN_INTERVAL if needed.
        const RESIZE_MIN_INTERVAL = 32
        let lastResize = 0
        const runResize = () => {
            this.resizeAnimationFrame = undefined
            this.resizePending = false
            if (!this.isAttachActive()) {
                return
            }
            lastResize = Date.now()
            doResize()
        }
        this.resizeHandler = () => {
            if (this.resizePending) {
                return
            }
            this.resizePending = true
            const wait = Math.max(0, RESIZE_MIN_INTERVAL - (Date.now() - lastResize))
            if (wait > 0) {
                this.resizeTimeout = setTimeout(() => {
                    this.resizeTimeout = undefined
                    this.resizeAnimationFrame = requestAnimationFrame(runResize)
                }, wait)
            } else {
                this.resizeAnimationFrame = requestAnimationFrame(runResize)
            }
        }

        const oldKeyUp = this.xtermCore._keyUp.bind(this.xtermCore)
        this.xtermCore._keyUp = (e: KeyboardEvent) => {
            this.xtermCore.updateCursorStyle(e)
            if (keyboardEventHandler('keyup', e)) {
                oldKeyUp(e)
            }
        }

        this.xterm.buffer.onBufferChange(() => {
            const altBufferActive = this.xterm.buffer.active.type === 'alternate'
            this.alternateScreenActive.next(altBufferActive)
            if (altBufferActive) {
                this.setSuggestion(null)
            }
        })
    }

    private isAtBottom (): boolean {
        const buffer = this.xterm.buffer.active
        return buffer.viewportY >= buffer.baseY - 1
    }

    private updatePinnedState (): void {
        // The alternate screen has nothing to scroll back to, and the view of the normal one waits
        // behind it for the program to be done: whether that is at the bottom is left as it was.
        if (this.xterm.buffer.active.type === 'alternate') {
            return
        }
        this.pinnedToBottom = this.isAtBottom()
        if (this.pinnedToBottom) {
            this.setUnseenRows(0)
        }
    }

    /** Says how many rows are below the view since it was last at the bottom; a count on its way is replaced */
    private setUnseenRows (rows: number): void {
        if (this.unseenRowsFrame !== undefined) {
            cancelAnimationFrame(this.unseenRowsFrame)
            this.unseenRowsFrame = undefined
        }
        if (rows !== this.unseenRows) {
            this.unseenRows = rows
            this.newRowsBelow.next(rows)
        }
    }

    /**
     * Keeps the pin in step with the view as it is scrolled, by whatever hand. Away from the bottom
     * it unpins at once, so that output arriving before the next frame does not pull the view back
     * down; whether it pins again is read on the next frame, when the scroll has settled.
     */
    private followScroll (): void {
        if (!this.isAtBottom()) {
            this.pinnedToBottom = false
        }
        if (this.pinnedStateFrame === undefined) {
            this.pinnedStateFrame = requestAnimationFrame(() => {
                this.pinnedStateFrame = undefined
                this.updatePinnedState()
            })
        }
    }

    /** Sends what reaches the session as input, saying whether the user brought it about */
    private sendInput (data: Buffer, fromUser: boolean): void {
        this.inputIsFromUser = fromUser
        this.input.next(data)
        this.inputIsFromUser = false
    }

    async attach (host: HTMLElement, profile: BaseTerminalProfile): Promise<void> {
        if (this.disposed) {
            return
        }
        this.element = host

        this.xterm.open(host)
        this.opened = true

        // Work around font loading bugs
        await new Promise(resolve => setTimeout(resolve, this.hostApp.platform === Platform.Web ? 1000 : 0))
        if (!this.isAttachActive()) {
            return
        }

        // Just configure the colors to avoid a flash
        this.configureColors(profile.terminalColorScheme)

        if (this.enableWebGL) {
            // A renderer made by a recovery asked for meanwhile, while attach() waited, is kept
            if (!this.webGLAddon) {
                this.attachWebGLAddon()
            }
            this.platformService.displayMetricsChanged$.pipe(
                takeUntil(this.destroyed$),
            ).subscribe(() => {
                this.webGLAddon?.clearTextureAtlas()
            })
        }

        // Allow an animation frame
        await new Promise(r => setTimeout(r, 100))
        if (!this.isAttachActive()) {
            return
        }

        this.ready.next()
        this.ready.complete()

        // The current match of a search is painted with a background only, leaving the text its own
        // color, which is hard to read on a bright background: its decoration is given a text color
        // to go with the background, a layer above the other matches, and a class to tell it by.
        const registerDecoration = this.xterm.registerDecoration.bind(this.xterm)
        this.xterm.registerDecoration = options => {
            const active = options.backgroundColor === SEARCH_ACTIVE_MATCH.background
            const decoration = registerDecoration({
                ...options,
                foregroundColor: active ? SEARCH_ACTIVE_MATCH.foreground : options.foregroundColor,
                layer: active ? 'top' : options.layer,
            })
            if (decoration && active) {
                decoration.onRender(element => element.classList.add('xterm-find-active-result-decoration'))
            }
            return decoration
        }

        // The matches in view are painted here, and painted anew when other rows come into view or
        // more text is printed, whatever the buffer holds.
        this.xterm.onScroll(() => this.scheduleViewportRepaint())
        this.xterm.onWriteParsed(() => {
            this.contentVersion++
            this.scheduleViewportRepaint()
        })
        this.xterm.onResize(() => this.scheduleViewportRepaint())

        window.addEventListener('resize', this.resizeHandler)

        // The GPU context is often dropped while the app is in the background;
        // retry recovery once the window is focused again and WebGL is usable.
        fromEvent(window, 'focus').pipe(
            takeUntil(this.destroyed$),
        ).subscribe(() => this.recoverRenderer())

        this.resizeHandler()

        // Allow an animation frame
        await new Promise(r => setTimeout(r, 0))
        if (!this.isAttachActive()) {
            return
        }

        // The wheel unpins before the terminal has had the scroll: every scroll is read as it
        // happens (followScroll), but a write may arrive between the two. Use capture phase —
        // xterm.js handles wheel events on its internal viewport element and may
        // stop propagation, so bubbling listeners on host would never fire.
        const wheelHandler = (event: WheelEvent) => {
            // Immediately unpin on scroll-up so that writes arriving before
            // the next animation frame don't yank the viewport back down.
            // Ctrl+wheel zooms instead of scrolling, so it does not unpin.
            if (event.deltaY < 0 && !event.ctrlKey) {
                this.pinnedToBottom = false
            }
            requestAnimationFrame(() => this.updatePinnedState())
        }


        this.hotkeysService.hotkey$
            .pipe(
                takeUntil(this.destroyed$),
                filter(hk => [
                    'scroll-up',
                    'scroll-down',
                    'scroll-page-up',
                    'scroll-page-down',
                    'scroll-to-top',
                    'scroll-to-bottom',
                ].includes(hk)),
            ).subscribe(hk => {
                if ([
                    'scroll-up',
                    'scroll-page-up',
                    'scroll-to-top',
                ].includes(hk)) {
                    this.pinnedToBottom = false
                }

                requestAnimationFrame(() => this.updatePinnedState())
            })

        this.hostEventHandlers = {
            wheel: wheelHandler,
            dragOver: event => this.dragOver.next(event as DragEvent),
            drop: event => this.drop.next(event as DragEvent),
            mousedown: event => this.mouseEvent.next(event as MouseEvent),
            mouseup: event => this.mouseEvent.next(event as MouseEvent),
            rightButtonCapture: event => {
                // Tabby handles right-click itself (menu/paste/copy), so don't let
                // xterm also report it to apps with mouse tracking enabled - some of
                // them paste on right-click, doubling the paste.
                // With right-click turned off, the click is the app's instead.
                const e = event as MouseEvent
                const rightClick = e.button === 2 || e.button === 0 && e.ctrlKey
                if (rightClick && this.isMouseTrackingActive() && this.configService.store.terminal.rightClick !== 'off') {
                    // "immediate" also skips our own bubble listener when the host itself is the target
                    event.stopImmediatePropagation()
                    this.mouseEvent.next(e)
                }
            },
            mousewheel: event => this.mouseEvent.next(event as MouseEvent),
            contextmenu: event => {
                event.preventDefault()
                event.stopPropagation()
            },
        }

        host.addEventListener('wheel', this.hostEventHandlers.wheel, { capture: true, passive: true })
        host.addEventListener('dragOver', this.hostEventHandlers.dragOver)
        host.addEventListener('drop', this.hostEventHandlers.drop)
        host.addEventListener('mousedown', this.hostEventHandlers.mousedown)
        host.addEventListener('mouseup', this.hostEventHandlers.mouseup)
        host.addEventListener('mousedown', this.hostEventHandlers.rightButtonCapture, true)
        host.addEventListener('mouseup', this.hostEventHandlers.rightButtonCapture, true)
        host.addEventListener('mousewheel', this.hostEventHandlers.mousewheel)
        host.addEventListener('contextmenu', this.hostEventHandlers.contextmenu)

        this.resizeObserver = new window['ResizeObserver'](() => this.resizeHandler())
        this.resizeObserver.observe(host)
    }

    detach (_host: HTMLElement): void {
        const host = this.element
        window.removeEventListener('resize', this.resizeHandler)
        if (this.resizeTimeout !== undefined) {
            clearTimeout(this.resizeTimeout)
            this.resizeTimeout = undefined
        }
        if (this.resizeAnimationFrame !== undefined) {
            cancelAnimationFrame(this.resizeAnimationFrame)
            this.resizeAnimationFrame = undefined
        }
        this.resizePending = false
        if (host && this.hostEventHandlers) {
            host.removeEventListener('wheel', this.hostEventHandlers.wheel, true)
            host.removeEventListener('dragOver', this.hostEventHandlers.dragOver)
            host.removeEventListener('drop', this.hostEventHandlers.drop)
            host.removeEventListener('mousedown', this.hostEventHandlers.mousedown)
            host.removeEventListener('mouseup', this.hostEventHandlers.mouseup)
            host.removeEventListener('mousedown', this.hostEventHandlers.rightButtonCapture, true)
            host.removeEventListener('mouseup', this.hostEventHandlers.rightButtonCapture, true)
            host.removeEventListener('mousewheel', this.hostEventHandlers.mousewheel)
            host.removeEventListener('contextmenu', this.hostEventHandlers.contextmenu)
            this.hostEventHandlers = undefined
        }
        this.resizeObserver?.disconnect()
        this.resizeObserver = undefined
        this.opened = false
        this.element = undefined
        this.setSuggestion(null)
    }

    destroy (): void {
        if (this.disposed) {
            return
        }
        this.disposed = true
        if (this.viewportRepaintTimer) {
            clearTimeout(this.viewportRepaintTimer)
            this.viewportRepaintTimer = null
        }
        if (this.unseenRowsFrame !== undefined) {
            cancelAnimationFrame(this.unseenRowsFrame)
        }
        if (this.element) {
            this.detach(this.element)
        }
        super.destroy()
        disposeWebglAddon(this.webGLAddon)
        this.xterm.dispose()
    }

    getSelection (): string {
        return this.xterm.getSelection()
    }

    copySelection (): void {
        const text = this.getSelection()
        if (!text.trim().length) {
            return
        }
        if (text.length < 1024 * 32 && this.configService.store.terminal.copyAsHTML) {
            this.platformService.setClipboard({
                text: this.getSelection(),
                html: this.getSelectionAsHTML(),
            })
        } else {
            this.platformService.setClipboard({
                text: this.getSelection(),
            })
        }
    }

    selectAll (): void {
        this.xterm.selectAll()
    }

    clearSelection (): void {
        this.xterm.clearSelection()
    }

    focus (): void {
        setTimeout(() => {
            // Don't steal focus from modal dialogs (e.g. the SSH password prompt)
            // or the tab's own overlay inputs - the deferred focus from a window
            // focus event would otherwise land right after the user clicks into one
            const active = document.activeElement
            const tabHost = this.element?.parentElement
            if (
                active instanceof HTMLElement
                && active !== this.xterm.textarea
                && active.matches('input, textarea, select')
                && ((tabHost?.contains(active) ?? false) || active.closest('ngb-modal-window') !== null)
            ) {
                return
            }
            this.xterm.focus()
        })
    }

    async write (data: string): Promise<void> {
        // Capture pinned state before the write — the async write yields
        // to the event loop, and RAF callbacks (e.g. from wheel events)
        // could change pinnedToBottom mid-write.
        const wasPinned = this.pinnedToBottom
        const savedViewportY = this.xterm.buffer.active.viewportY
        await this.flowControl.write(data)
        if (wasPinned) {
            this.xtermCore._scrollToBottom()
        } else {
            // Restore scroll position — xterm internally disturbs viewportY
            // during fast output, and the patched-out scrollToBottom no-op
            // prevents xterm from correcting it.
            const maxScroll = this.xterm.buffer.active.baseY
            const targetY = Math.min(savedViewportY, maxScroll)
            if (this.xterm.buffer.active.viewportY !== targetY) {
                this.xterm.scrollToLine(targetY)
            }
        }
    }

    betweenWrites (work: () => void): Promise<void> {
        // The terminal answers an empty writing once all given to it before is written. It is not
        // counted on to: should it never answer, the writings of the tab go on, without `work`.
        return new Promise<void>(resolve => {
            const giveUp = setTimeout(() => {
                console.warn('The terminal did not say when it was between two writings; what was to run there is not run')
                resolve()
            }, 5000)
            this.xterm.write('', () => {
                clearTimeout(giveUp)
                try {
                    work()
                } catch (error) {
                    console.error('What was to run between the terminal\'s writings failed', error)
                } finally {
                    resolve()
                }
            })
        })
    }

    clear (): void {
        this.xterm.clear()
        // The terminal keeps the selection it had, on rows that are gone now: a search would go
        // on from there and land on what is not there, the rows being counted round.
        this.xterm.clearSelection()
        // Nothing is left behind the view, so it is at the bottom, whatever was scrolled back for
        this.updatePinnedState()
    }

    resetTerminalModes (): void {
        // Disable mouse tracking modes (normal, button-event, any-event)
        // and SGR extended mouse mode to prevent stale mouse tracking
        // from leaking escape sequences as text after session reconnection
        this.xterm.write('\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l')
        // Disable bracketed paste mode
        this.xterm.write('\x1b[?2004l')
        // Re-enable the cursor (DECTCEM). The old session may have died while an
        // application had hidden it with ?25l; the reused xterm keeps that state
        // and the new shell does not necessarily emit ?25h, leaving no cursor
        // after a reconnect (#11307).
        this.xterm.write('\x1b[?25h')
    }

    visualBell (): void {
        if (this.element) {
            this.element.style.animation = 'none'
            // Force a synchronous reflow so the browser registers the cleared
            // animation before it is reassigned. Without this, repeated bells
            // arriving while a shake is still playing coalesce into a single
            // frame and the animation fails to restart (#11303).
            void this.element.offsetWidth
            this.element.style.animation = 'terminalShakeFrames 0.3s ease'
        }
    }

    scrollToTop (): void {
        this.pinnedToBottom = false
        this.xterm.scrollToTop()
    }

    scrollPages (pages: number): void {
        this.xterm.scrollPages(pages)
        this.updatePinnedState()
    }

    scrollLines (amount: number): void {
        this.xterm.scrollLines(amount)
        this.updatePinnedState()
    }

    scrollToBottom (): void {
        this.pinnedToBottom = true
        this.xtermCore._scrollToBottom()
        this.setUnseenRows(0)
    }

    private configureColors (scheme: TerminalColorScheme | null): void {
        const appColorScheme = this.themes._getActiveColorScheme()

        scheme = scheme ?? appColorScheme

        const theme: ITheme = {
            foreground: scheme.foreground,
            selectionBackground: scheme.selection ?? '#88888888',
            selectionForeground: scheme.selectionForeground ?? undefined,
            background: getXtermBackgroundColor(this.configService, this.themes, scheme),
            cursor: scheme.cursor,
            cursorAccent: scheme.cursorAccent,
            overviewRulerBorder: '#00000000',
        }

        for (let i = 0; i < COLOR_NAMES.length; i++) {
            theme[COLOR_NAMES[i]] = scheme.colors[i]
        }

        if (this.configService.store.terminal.paletteGenerate) {
            theme.extendedAnsi = generatePalette(
                scheme.colors,
                scheme.background,
                scheme.foreground,
                this.configService.store.terminal.paletteHarmonious,
            )
        }

        if (!deepEqual(this.configuredTheme, theme)) {
            this.xterm.options.theme = theme
            this.configuredTheme = theme
        }
    }

    configure (profile: BaseTerminalProfile): void {
        const config = this.configService.store

        setImmediate(() => {
            if (this.xterm.cols && this.xterm.rows && this.xtermCore.charMeasure) {
                if (this.xtermCore.charMeasure) {
                    this.xtermCore.charMeasure.measure(this.xtermCore.options)
                }
                if (this.xtermCore.renderer) {
                    this.xtermCore.renderer._updateDimensions()
                }
                this.resizeHandler()
            }
        })

        this.xtermCore.browser = {
            ...this.xtermCore.browser,
            isWindows: this.hostApp.platform === Platform.Windows,
            isLinux: this.hostApp.platform === Platform.Linux,
            isMac: this.hostApp.platform === Platform.macOS,
        }

        this.xterm.options.fontFamily = getCSSFontFamily(config)
        this.xterm.options.cursorStyle = {
            beam: 'bar',
        }[config.terminal.cursor] || config.terminal.cursor
        this.xterm.options.cursorBlink = config.terminal.cursorBlink
        this.xterm.options.macOptionIsMeta = config.terminal.altIsMeta
        if (this.hostApp.platform === Platform.macOS) {
            this.xterm.options.rightClickSelectsWord = config.terminal.rightClickSelectsWord
        }
        this.xterm.options.scrollback = config.terminal.scrollbackLines
        this.xterm.options.wordSeparator = config.terminal.wordSeparator
        this.xterm.options.drawBoldTextInBrightColors = config.terminal.drawBoldTextInBrightColors
        this.xterm.options.fontWeight = config.terminal.fontWeight
        this.xterm.options.fontWeightBold = config.terminal.fontWeightBold
        this.xterm.options.minimumContrastRatio = config.terminal.minimumContrastRatio
        this.configuredFontSize = config.terminal.fontSize
        this.configuredLinePadding = config.terminal.linePadding
        this.setFontSize()

        this.copyOnSelect = config.terminal.copyOnSelect

        this.configureColors(profile.terminalColorScheme)

        if (this.opened && config.terminal.ligatures && !this.ligaturesAddon && this.hostApp.platform !== Platform.Web) {
            this.ligaturesAddon = new LigaturesAddon()
            this.xterm.loadAddon(this.ligaturesAddon)
        }
    }

    setZoom (zoom: number): void {
        this.zoom = zoom
        this.setFontSize()
        this.resizeHandler()
    }

    findNext (term: string, searchOptions?: SearchOptions): SearchState {
        return this.find('next', term, searchOptions)
    }

    findPrevious (term: string, searchOptions?: SearchOptions): SearchState {
        return this.find('previous', term, searchOptions)
    }

    /**
     * Shows where `term` is found and says how often, without going to a match: for a search as
     * its text is typed. Nothing is selected and the view stays where it is. A pattern that does
     * not compile throws, which the find dialog reports.
     */
    highlightMatches (term: string, searchOptions?: SearchOptions): SearchState {
        const pattern = searchPattern(term, searchOptions)
        if (!pattern) {
            throw new Error('Invalid regular expression')
        }
        if (term !== this.lastSearchedTerm) {
            // the matches are others than those the search stood on
            this.searchIndex = -1
        }
        this.readMatches(pattern, term, searchOptions)
        this.paintMatches(term, searchOptions)
        return { resultCount: this.searchMatches.length, capped: this.searchCapped }
    }

    /**
     * Goes from match to match over the buffer. The matches are read row by row, once for a
     * search, and kept while the text and the options are the same and nothing was written since.
     * A pattern that does not compile throws, which the find dialog reports.
     */
    private find (way: 'next' | 'previous', term: string, searchOptions?: SearchOptions): SearchState {
        const pattern = searchPattern(term, searchOptions)
        if (!pattern) {
            throw new Error('Invalid regular expression')
        }
        if (this.copyOnSelect) {
            this.preventNextOnSelectionChangeEvent = true
        }
        const buffer = this.xterm.buffer.active
        const selection = this.xterm.getSelectionPosition()
        if (selection && selection.end.y >= buffer.length) {
            // A selection on rows that are gone, after the buffer was cleared: the search would go
            // on from there and land on what is not there.
            this.byTheSearch(() => this.xterm.clearSelection())
        }
        // a search that goes on with the same text starts after the match it stands on, a new one at it
        const sameText = this.lastSearchedTerm === term
        this.lastSearchedTerm = term
        this.readMatches(pattern, term, searchOptions)
        if (!this.searchMatches.length) {
            this.searchIndex = -1
            this.byTheSearch(() => this.xterm.clearSelection())
            this.clearActiveMatch()
            this.paintMatches(term, searchOptions)
            return { resultCount: 0 }
        }
        // With nothing selected, the search starts from what is in view rather than from the top
        // of the buffer: a search that jumped to the first line ever printed is of no use to
        // someone who scrolled back to read a passage. A selection made by hand, wherever it is, is
        // where the search goes on from, as the match the last search landed on is.
        //
        // A match the last search landed on is that only for the text it was found for. For a text
        // newly typed it is nothing: it is a match of another text, and taken for the place to start
        // from it may stand in the way of every match there is.
        //
        // Where that match is now is known by its marker, which goes with its row. The selection
        // does not: when rows leave a buffer that is full, it stays where it was with other text
        // under it, and nothing says so. So a search that goes on with its text starts from its
        // match, unless the selection was made by hand since. When the match has left the buffer
        // with its rows, the search starts from what is in view, as with nothing selected.
        const standingOnAMatch = this.searchIndex >= 0
        const standing = this.xterm.getSelectionPosition() ?? null
        const marker = this.activeMarker
        const fromTheMatch = sameText && standingOnAMatch && !this.selectionByHand && !!marker
        const matchGone = fromTheMatch && marker.isDisposed
        let selected: SearchSelection | null = standing && (sameText || !standingOnAMatch) ? standing : null
        if (fromTheMatch) {
            selected = matchGone ? null : this.whereTheMatchIsNow()
        }
        const origin = selected ? undefined : this.searchOrigin(way)
        const wrapAround = searchOptions?.wrapAround ?? true
        let nextIndex = way === 'next'
            ? nextMatchIndex(this.searchMatches, selected, sameText, origin, wrapAround)
            : previousMatchIndex(this.searchMatches, selected, sameText, origin, wrapAround)
        if (nextIndex < 0 && !sameText) {
            // A search is starting out, for a text it did not go on with, and there is nothing to
            // be found from where it starts: what is looked for has to be found, wherever it is,
            // where going round is off too. A search that goes on with its text does not go round
            // unasked: past the last match it stops there.
            nextIndex = way === 'next'
                ? nextMatchIndex(this.searchMatches, null, sameText, undefined, true)
                : previousMatchIndex(this.searchMatches, null, sameText, undefined, true)
        }
        if (nextIndex < 0) {
            if (matchGone) {
                // there is nothing to show again: the match the search stood on is gone with its rows
                this.searchIndex = -1
                this.byTheSearch(() => this.xterm.clearSelection())
                this.clearActiveMatch()
            } else if (fromTheMatch) {
                // Past the last match, with no going round: the match the search stands on is shown
                // again where it is now, brought back into view should output have pushed it out,
                // so that it is plain where the search stopped.
                const again = this.landedMatchNow()
                const at = again ? this.searchMatches.findIndex(match => match.row === again.row && match.col === again.col) : -1
                if (again && at >= 0) {
                    this.searchIndex = at
                    this.selectMatch(again)
                }
            } else if (this.searchIndex >= 0 && this.searchIndex < this.searchMatches.length) {
                this.selectMatch(this.searchMatches[this.searchIndex])
            }
            this.paintMatches(term, searchOptions)
            return {
                resultIndex: this.searchIndex >= 0 && this.searchIndex < this.searchMatches.length ? this.searchIndex : undefined,
                resultCount: this.searchMatches.length,
                capped: this.searchCapped,
                noMore: true,
            }
        }
        this.searchIndex = nextIndex
        this.selectMatch(this.searchMatches[this.searchIndex])
        this.paintMatches(term, searchOptions)
        return { resultIndex: this.searchIndex, resultCount: this.searchMatches.length, capped: this.searchCapped }
    }

    /**
     * Where a search with nothing selected starts: the top row in view for a search onwards, the
     * bottom one for a search backwards, so that the first match landed on is one the user can
     * already see, or the next one after it.
     */
    private searchOrigin (way: 'next' | 'previous'): SearchPosition {
        const buffer = this.xterm.buffer.active
        const row = way === 'next' ? buffer.viewportY : Math.min(buffer.viewportY + this.xterm.rows - 1, buffer.length - 1)
        return { x: 0, y: Math.max(0, row) }
    }

    /** Makes the matches of the search over the buffer, unless those made before still hold */
    private readMatches (pattern: RegExp, term: string, searchOptions?: SearchOptions): void {
        const key = JSON.stringify([term, searchOptions?.regex, searchOptions?.caseSensitive, searchOptions?.wholeWord])
        if (this.searchKey === key && this.searchedVersion === this.contentVersion) {
            return
        }
        const scan = scanRows(this.xterm.buffer.active, pattern, !!searchOptions?.wholeWord)
        this.searchMatches = scan.matches
        this.searchCapped = !scan.complete
        this.searchKey = key
        this.searchedVersion = this.contentVersion
        this.paintRuler()
    }

    /**
     * Selects a match, marks it as the current one, and scrolls it into view if it is not.
     * Going to a match is a scroll of the user's, like a turn of the wheel: the view leaves the
     * bottom, and output that comes in from then on must not pull it back there, or the match
     * would be out of sight at once on a terminal that keeps printing.
     */
    private selectMatch (match: SearchMatch): void {
        this.clearActiveMatch()
        const buffer = this.xterm.buffer.active
        // the selection takes the row the match starts on; what carries over to the next rows is marked out the same
        this.byTheSearch(() => this.xterm.select(match.col, match.row, match.width))
        this.activeMatch = match
        this.selectionByHand = false
        this.markActive([match, ...(match.parts ?? []).slice(1)])
        if (match.row < buffer.viewportY || match.row >= buffer.viewportY + this.xterm.rows) {
            this.pinnedToBottom = false
            this.xterm.scrollLines(match.row - buffer.viewportY - Math.floor(this.xterm.rows / 2))
        } else {
            this.updatePinnedState()
        }
    }

    /** Does what changes the selection as the search does, which is no selection made by hand */
    private byTheSearch (change: () => void): void {
        this.selectingByTheSearch = true
        try {
            change()
        } finally {
            this.selectingByTheSearch = false
        }
    }

    /**
     * The match the search last landed on as it is now, its rows having moved up the buffer as rows
     * left it; null when it is gone with them.
     */
    private landedMatchNow (): SearchMatch | null {
        const match = this.activeMatch
        const marker = this.activeMarker
        if (!match || !marker || marker.isDisposed) {
            return null
        }
        const moved = marker.line - match.row
        if (moved === 0) {
            return match
        }
        return {
            ...match,
            row: match.row + moved,
            ...(match.parts ? { parts: match.parts.map(part => ({ ...part, row: part.row + moved })) } : {}),
        }
    }

    /** From the first cell of the match the search last landed on to its last, where they are now */
    private whereTheMatchIsNow (): SearchSelection {
        const match = this.landedMatchNow()
        if (!match) {
            return { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } }
        }
        const last = (match.parts ?? [match])[(match.parts ?? [match]).length - 1]
        return { start: { x: match.col, y: match.row }, end: { x: last.col + last.width, y: last.row } }
    }

    /** Marks the current match in blue, on each of the rows it takes */
    private markActive (parts: SearchMatchPart[]): void {
        const buffer = this.xterm.buffer.active
        const cursorLine = buffer.baseY + buffer.cursorY
        parts.forEach((part, index) => {
            const marker = this.xterm.registerMarker(part.row - cursorLine)
            const decoration = this.xterm.registerDecoration({
                marker,
                x: part.col,
                width: part.width,
                backgroundColor: SEARCH_ACTIVE_MATCH.background,
                // the ruler shows the match once, on the row it starts on
                overviewRulerOptions: index === 0 ? { color: SEARCH_ACTIVE_MATCH.overviewRuler, position: 'center' } : undefined,
            })
            if (!decoration) {
                marker.dispose()
                return
            }
            if (index === 0) {
                this.activeMarker = marker
                this.activeDecoration = decoration
            } else {
                this.activeExtraMarkers.push(marker)
                this.activeExtraDecorations.push(decoration)
            }
        })
    }

    private clearActiveMatch (): void {
        this.activeDecoration?.dispose()
        this.activeDecoration = null
        this.activeMarker?.dispose()
        this.activeMarker = null
        this.activeMatch = null
        for (const decoration of this.activeExtraDecorations) {
            decoration.dispose()
        }
        for (const marker of this.activeExtraMarkers) {
            marker.dispose()
        }
        this.activeExtraDecorations = []
        this.activeExtraMarkers = []
    }

    /** Marks the rows with a match in the overview ruler, from the top of the buffer, as many as are kept */
    private paintRuler (): void {
        this.clearRuler()
        const cursorLine = this.xterm.buffer.active.baseY + this.xterm.buffer.active.cursorY
        let marked = -1
        for (const { row } of this.searchMatches) {
            if (row === marked) {
                continue
            }
            marked = row
            if (this.rulerDecorations.length >= RULER_ROWS) {
                return
            }
            const marker = this.xterm.registerMarker(row - cursorLine)
            const decoration = this.xterm.registerDecoration({
                marker,
                overviewRulerOptions: { color: SEARCH_MATCH.overviewRuler, position: 'center' },
            })
            if (decoration) {
                this.rulerMarkers.push(marker)
                this.rulerDecorations.push(decoration)
            }
        }
    }

    private clearRuler (): void {
        for (const decoration of this.rulerDecorations) {
            decoration.dispose()
        }
        for (const marker of this.rulerMarkers) {
            marker.dispose()
        }
        this.rulerMarkers = []
        this.rulerDecorations = []
    }

    cancelSearch (): void {
        this.clearActiveMatch()
        this.clearRuler()
        this.lastSearchedTerm = undefined
        this.searchKey = ''
        this.searchedVersion = -1
        this.searchMatches = []
        this.searchIndex = -1
        this.selectionByHand = false
        this.viewportSearch = null
        this.paintViewport()
        this.focus()
    }

    /**
     * Shows the rest of a command after the cursor, in gray, or takes it away; what shows is taken
     * with → or End. It stays where it was put: whoever shows it shows it anew when the terminal
     * moves on, and it goes when the terminal does. Nothing that cannot be seen is left to be
     * taken: a cursor scrolled back out of view has no suggestion.
     */
    setSuggestion (suggestion: InlineSuggestion | null): void {
        // The terminal gone, there is nothing to show a suggestion on, and none shown to take
        // away. Asked all the same, as a tab is let go of after its terminal is.
        if (this.disposed) {
            return
        }
        this.suggestion = null
        const cell = this.xtermCore._renderService?.dimensions?.css?.cell
        const screen = suggestion && this.xterm.element?.querySelector('.xterm-screen')
        if (!suggestion || !screen || !cell?.width || !cell?.height || this.isAlternateScreenActive()) {
            this.hideSuggestion()
            return
        }
        // the row of the cursor on screen; past the bottom while scrolled back
        const buffer = this.xterm.buffer.active
        const row = buffer.baseY + buffer.cursorY - buffer.viewportY
        if (row < 0 || row >= this.xterm.rows || buffer.cursorX >= this.xterm.cols) {
            this.hideSuggestion()
            return
        }
        const element = this.suggestionElement?.isConnected ? this.suggestionElement : document.createElement('span')
        if (!element.isConnected) {
            element.className = 'xterm-inline-suggestion'
            screen.appendChild(element)
            this.suggestionElement = element
        }
        // drawn like the text of the terminal it completes, faint
        const options = this.xterm.options
        element.style.fontFamily = options.fontFamily ?? ''
        element.style.fontSize = `${options.fontSize}px`
        element.style.fontWeight = options.fontWeight ? String(options.fontWeight) : ''
        element.style.letterSpacing = `${options.letterSpacing ?? 0}px`
        element.style.lineHeight = `${cell.height}px`
        element.style.color = options.theme?.foreground ?? ''
        element.textContent = suggestion.text
        element.style.left = `${buffer.cursorX * cell.width}px`
        element.style.top = `${row * cell.height}px`
        this.suggestion = suggestion
    }

    private hideSuggestion (): void {
        this.suggestionElement?.remove()
        this.suggestionElement = null
    }

    /** Paints the matches of this search that are in view, and goes on doing so as others come into view */
    private paintMatches (term: string, options?: SearchOptions): void {
        this.viewportSearch = { term, options }
        if (this.viewportRepaintTimer) {
            clearTimeout(this.viewportRepaintTimer)
            this.viewportRepaintTimer = null
        }
        this.paintViewport()
    }

    /** Paints the rows in view anew a moment later, once more than a trickle of them has come in */
    private scheduleViewportRepaint (): void {
        if (!this.viewportSearch || this.viewportRepaintTimer) {
            return
        }
        this.viewportRepaintTimer = setTimeout(() => {
            this.viewportRepaintTimer = null
            this.paintViewport()
        }, 50)
    }

    /**
     * Takes out of the terminal's list of decorations what it could not take out itself. The list
     * is ordered by the line of each decoration's marker, and a decoration is looked up in it by
     * halves. When the terminal lets a row go, on clearing the screen or on a scrollback that is
     * full, it disposes the marker of a decoration on it, and a marker that is disposed has no line
     * any more: the decoration is not found in the list again, stays in it out of order, and hides
     * the rows next to it from the renderer. The list is brought up to date first, then it is
     * rebuilt without what is left that has no line.
     */
    private forgetDroppedDecorations (): void {
        const list = this.xtermCore._decorationService?._decorations
        if (!list) {
            return
        }
        // a copy of the list, taking which has the list brought up to date
        const decorations: IDecoration[] = [...list.values()]
        if (decorations.some(decoration => decoration.marker.isDisposed)) {
            list._array = decorations.filter(decoration => !decoration.marker.isDisposed)
        }
    }

    /**
     * What is to be painted on the rows from `firstRow` up to `lastRow`: where each piece of a
     * match is, by row, column and width. The rows are read as the search read the buffer, each
     * group of them once: a line of text wrapped over thousands of rows is not read over for every
     * row of it that is in view. Nothing when no search is shown, or its text is no pattern.
     */
    private piecesInViewport (firstRow: number, lastRow: number): Map<string, SearchMatchPart> | null {
        const search = this.viewportSearch
        const pattern = search ? searchPattern(search.term, search.options) : null
        if (!search || !pattern) {
            return null
        }
        const parts: SearchMatchPart[] = []
        const wholeWordOnly = !!search.options?.wholeWord
        for (const { start, lines } of rowGroups(this.xterm.buffer.active, firstRow, lastRow)) {
            for (const match of lineMatches(lines, start, pattern, wholeWordOnly)) {
                parts.push(...(match.parts ?? [match]).filter(part => part.row >= firstRow && part.row < lastRow))
            }
        }
        const pieces = new Map<string, SearchMatchPart>()
        for (const run of highlightRuns(parts, MAX_PAINTED_RUNS)) {
            pieces.set(paintedAt(run.row, run.col, run.width), run)
        }
        return pieces
    }

    /**
     * Paints every match of the last search on the rows in view, and goes on doing so as others
     * come into view. What is painted already and is to be painted still stays where its marker
     * has it: only what came into view is made, and what left it, lost its row, or is a match no
     * longer goes.
     */
    private paintViewport (): void {
        this.forgetDroppedDecorations()
        const buffer = this.xterm.buffer.active
        const wanted = this.piecesInViewport(buffer.viewportY, Math.min(buffer.viewportY + this.xterm.rows, buffer.length))
        const staying = new Set<string>()
        const pieces: ViewportPiece[] = []
        for (const piece of this.viewportPieces) {
            // a marker gone with its row leaves its piece no place
            const place = piece.marker.isDisposed ? null : paintedAt(piece.marker.line, piece.col, piece.width)
            if (place !== null && wanted?.has(place)) {
                staying.add(place)
                pieces.push(piece)
            } else {
                // the decoration before its marker: a marker that is disposed first takes its line away
                piece.decoration.dispose()
                piece.marker.dispose()
            }
        }
        this.viewportPieces = pieces
        const cursorLine = buffer.baseY + buffer.cursorY
        for (const [place, run] of wanted ?? []) {
            if (staying.has(place)) {
                continue
            }
            const marker = this.xterm.registerMarker(run.row - cursorLine)
            const decoration = this.xterm.registerDecoration({
                marker,
                x: run.col,
                width: run.width,
                foregroundColor: SEARCH_MATCH.foreground,
                backgroundColor: SEARCH_MATCH.background,
            })
            if (decoration) {
                decoration.onRender(element => element.classList.add('xterm-find-result-decoration'))
                this.viewportPieces.push({ marker, decoration, col: run.col, width: run.width })
            } else {
                marker.dispose()
            }
        }
    }

    saveState (): any {
        return this.serializeAddon.serialize({
            excludeAltBuffer: true,
            excludeModes: true,
            scrollback: 1000,
        })
    }

    restoreState (state: string): void {
        this.xterm.write(state)
    }

    supportsBracketedPaste (): boolean {
        return this.xterm.modes.bracketedPasteMode
    }

    isMouseTrackingActive (): boolean {
        return this.xterm.modes.mouseTrackingMode !== 'none'
    }

    isAlternateScreenActive (): boolean {
        return this.xterm.buffer.active.type === 'alternate'
    }

    private setFontSize () {
        const scale = Math.pow(1.1, this.zoom)
        this.xterm.options.fontSize = this.configuredFontSize * scale
        // eslint-disable-next-line @typescript-eslint/restrict-plus-operands
        this.xterm.options.lineHeight = Math.max(1, (this.configuredFontSize + this.configuredLinePadding * 2) / this.configuredFontSize)
        this.resizeHandler()
    }

    /**
     * Redraw the terminal and recover the renderer when its tab is shown again.
     * Reactivating clears stale renderer state left behind while the tab was
     * hidden, and flushes any GPU context recovery deferred until now.
     */
    reactivate (): void {
        // Nothing is to be recovered in a pane that is not attached: its renderer is made by
        // attach(), which a tab is shown before it has run to the end. A recovery asked for
        // until then would only stay pending, and when the pane is shown again after that it
        // would make a second renderer in place of the one attach() made. The first xterm lets
        // go of without the cursor blink timer of the WebGL addon, which keeps it, and the whole
        // terminal with it, alive for as long as the app runs.
        if (!this.isAttachActive()) {
            return
        }
        // An app- or window-level GPU reset can blank the canvas without firing
        // xterm's per-canvas contextlost event, so pendingRendererRecovery stays
        // unset. Treat a WebGL frontend that has lost its addon as needing
        // recovery too, so a shown-but-blank pane always gets its context back
        // instead of relying on a manual window resize.
        if (this.pendingRendererRecovery || this.enableWebGL && !this.webGLAddon) {
            this.pendingRendererRecovery = true
            this.recoverRenderer()
        } else {
            // The pane is shown with a live renderer, so any earlier transient
            // losses shouldn't count against a future recovery — reset the budget
            // to avoid permanently downgrading the pane to the DOM renderer.
            this.rendererRecoveryAttempts = 0
            this.redraw()
        }
    }

    private attachWebGLAddon (): void {
        // The renderer there is, if any, is let go of first: xterm drops it when the new one is
        // set without the cursor blink timer of the addon, as above
        disposeWebglAddon(this.webGLAddon)
        const addon = new WebglAddon()
        // xterm fires this when the GPU drops the canvas context (driver reset,
        // backgrounded app, too many live contexts).
        addon.onContextLoss(() => this.onWebGLContextLoss())
        this.xterm.loadAddon(addon)
        this.webGLAddon = addon
        // A renderer made now is a whole one, whatever recovery was pending
        this.pendingRendererRecovery = false
    }

    private onWebGLContextLoss (): void {
        disposeWebglAddon(this.webGLAddon)
        this.webGLAddon = undefined
        this.pendingRendererRecovery = true
        this.recoverRenderer()
    }

    /**
     * Recreate the WebGL renderer after a lost GPU context. A new context can
     * only be created on a visible, focused canvas, so this no-ops while the
     * tab is hidden and is retried on reactivation or window focus.
     */
    private recoverRenderer (): void {
        if (!this.pendingRendererRecovery || !this.canRecoverRenderer()) {
            return
        }
        this.pendingRendererRecovery = false
        if (this.rendererRecoveryAttempts < MAX_WEBGL_RECOVERY_ATTEMPTS) {
            this.rendererRecoveryAttempts++
            this.attachWebGLAddon()
        }
        // Once the retry budget is exhausted xterm falls back to its DOM renderer.
        this.redraw()
    }

    private canRecoverRenderer (): boolean {
        return !!this.element && this.element.offsetParent !== null && document.hasFocus()
    }

    private redraw (): void {
        const renderService = this.xtermCore._renderService
        renderService?.clear()
        // handleResize() alone is a no-op when cols/rows are unchanged
        // resizeHandler() runs a real fitAddon.fit() and an
        // explicit _renderRows(), forcing a full repaint
        this.resizeHandler()
        renderService?.handleResize(this.xterm.cols, this.xterm.rows)
    }

    private getSelectionAsHTML (): string {
        return this.serializeAddon.serializeAsHTML({ includeGlobalBackground: true, onlySelection: true  })
    }
}

/** @hidden */
export class XTermWebGLFrontend extends XTermFrontend {
    protected enableWebGL = true
}
