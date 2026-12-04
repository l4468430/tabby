import { ChangeDetectorRef, Component, ElementRef, HostBinding, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core'
import { Subscription } from 'rxjs'
import { AppService, ConfigService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import type { QuickCommand } from '../api'
import { SessionToolsService } from '../sessionTools.service'
import { filterQuickCommandsByGroup, quickCommandGroups, quickCommandPreview, UNGROUPED_FILTER } from './quickSend'
import {
    everyQuickCommandSelected,
    forgetUnlistedQuickCommands,
    pickQuickCommands,
    pickedQuickCommands,
    quickCommandSelected,
    toggleQuickCommandSelected,
} from './quickCommandSelection'
import {
    clampPanelLayout,
    parsePanelLayout,
    QuickPanelLayout,
} from './quickCommandsPanelLayout'

const PANEL_LAYOUT_KEY = 'sessionTools.quickCommandsPanelLayout'
const DOCK_COLLAPSED_WIDTH = 34

/**
 * Non-blocking quick commands panel that can float freely over the terminal (draggable & resizable)
 * or dock to the right side of the window. Clicking a command or Record keeps the panel open.
 *
 * A command is deleted from a button on its row, or several together once they are picked out: a
 * click on a row then picks it out instead of running it.
 */
@Component({
    selector: 'session-tools-quick-commands-panel',
    templateUrl: './quickCommandsPanel.component.pug',
    styleUrls: ['./quickCommandsPanel.component.scss'],
})
export class QuickCommandsPanelComponent implements OnInit, OnDestroy {
    @ViewChild('filterInput') filterInput?: ElementRef<HTMLInputElement>

    visible = false
    filter = ''
    selectedGroup = ''
    selectedIndex = 0
    readonly ungroupedFilter = UNGROUPED_FILTER
    layout: QuickPanelLayout = parsePanelLayout(null, window.innerWidth, window.innerHeight)

    /**
     * Whether quick commands are being picked out for a deletion together: a click on one then picks
     * it out instead of running it.
     */
    selecting = false

    /** What is picked out, told by what it holds */
    private selection = new Set<string>()

    private subscriptions: Subscription[] = []
    private dragCleanup: (() => void) | null = null

    constructor (
        private hostRef: ElementRef<HTMLElement>,
        private tools: SessionToolsService,
        private app: AppService,
        private config: ConfigService,
        private cdr: ChangeDetectorRef,
        private zone: NgZone,
    ) { }

    @HostBinding('class.d-none') get hostHidden (): boolean {
        return !this.visible
    }

    @HostBinding('class.host-floating') get hostFloating (): boolean {
        return this.visible && this.layout.mode === 'floating'
    }

    @HostBinding('class.host-docked') get hostDocked (): boolean {
        return this.visible && this.layout.mode === 'docked'
    }

    @HostBinding('style.left.px') get hostLeft (): number | null {
        return this.visible && this.layout.mode === 'floating' ? this.layout.x : null
    }

    @HostBinding('style.top.px') get hostTop (): number | null {
        return this.visible && this.layout.mode === 'floating' ? this.layout.y : null
    }

    @HostBinding('style.width.px') get hostWidth (): number | null {
        if (!this.visible) {
            return null
        }
        if (this.layout.mode === 'docked') {
            return this.layout.collapsed ? DOCK_COLLAPSED_WIDTH : this.layout.dockWidth
        }
        return this.layout.collapsed ? Math.min(this.layout.width, 260) : this.layout.width
    }

    @HostBinding('style.height.px') get hostHeight (): number | null {
        if (!this.visible || this.layout.mode !== 'floating' || this.layout.collapsed) {
            return null
        }
        return this.layout.height
    }

    ngOnInit (): void {
        this.layout = parsePanelLayout(this.readSavedLayout(), window.innerWidth, window.innerHeight)
        const refresh = () => {
            if (this.visible) {
                this.zone.run(() => {
                    // what is picked out lasts only as long as it is listed
                    this.forgetUnlisted()
                    this.cdr.detectChanges()
                })
            }
        }
        this.subscriptions.push(
            this.tools.commandRecordingChanged$.subscribe(refresh),
            this.app.activeTabChange$.subscribe(refresh),
            this.config.changed$.subscribe(refresh),
        )
        window.addEventListener('resize', this.onWindowResize)
    }

    ngOnDestroy (): void {
        this.dragCleanup?.()
        window.removeEventListener('resize', this.onWindowResize)
        for (const sub of this.subscriptions) {
            sub.unsubscribe()
        }
    }

    private readonly onWindowResize = (): void => {
        this.layout = clampPanelLayout(this.layout, window.innerWidth, window.innerHeight)
        if (this.visible) {
            this.zone.run(() => { this.cdr.detectChanges() })
        }
    }

    open (focusSearch = true): void {
        this.visible = true
        this.layout = clampPanelLayout({ ...this.layout, collapsed: false }, window.innerWidth, window.innerHeight)
        this.reparentHost()
        this.saveLayout()
        this.cdr.detectChanges()
        if (focusSearch) {
            setTimeout(() => this.focusFilter())
        }
    }

    close (): void {
        if (!this.visible) {
            return
        }
        this.visible = false
        // the panel is not left in the middle of picking quick commands out
        this.stopSelecting()
        this.reparentHost()
        this.cdr.detectChanges()
        this.activeTerminal?.frontend?.focus()
    }

    toggle (): void {
        if (!this.visible) {
            this.open(true)
        } else if (this.layout.collapsed) {
            this.layout = clampPanelLayout({ ...this.layout, collapsed: false }, window.innerWidth, window.innerHeight)
            this.saveLayout()
            this.cdr.detectChanges()
            setTimeout(() => this.focusFilter())
        } else {
            this.close()
        }
    }

    openOrFocus (): void {
        if (!this.visible) {
            this.open(true)
            return
        }
        if (this.layout.collapsed) {
            this.open(true)
            return
        }
        const input = this.filterInput?.nativeElement
        if (input && document.activeElement !== input) {
            this.focusFilter()
        } else {
            this.close()
        }
    }

    focusFilter (): void {
        const input = this.filterInput?.nativeElement
        if (input) {
            input.focus()
            input.select()
        }
    }

    toggleMode (): void {
        const nextMode = this.layout.mode === 'floating' ? 'docked' : 'floating'
        this.layout = clampPanelLayout({ ...this.layout, mode: nextMode, collapsed: false }, window.innerWidth, window.innerHeight)
        this.reparentHost()
        this.saveLayout()
        this.cdr.detectChanges()
    }

    toggleCollapse (): void {
        this.layout = clampPanelLayout({ ...this.layout, collapsed: !this.layout.collapsed }, window.innerWidth, window.innerHeight)
        this.saveLayout()
        this.cdr.detectChanges()
    }

    get activeTerminal (): BaseTerminalTabComponent<any> | null {
        return this.tools.getFocusedTerminalTab()
    }

    get canRecord (): boolean {
        return !!this.activeTerminal?.session?.open
    }

    get recordingTab (): BaseTerminalTabComponent<any> | null {
        const current = this.activeTerminal
        if (current && this.tools.isRecordingCommands(current)) {
            return current
        }
        return this.tools.activeRecordingTabs()[0]?.tab ?? null
    }

    get recordedCount (): number {
        const tab = this.recordingTab
        return tab ? this.tools.recordedCommandCount(tab) : 0
    }

    get allCommands (): QuickCommand[] {
        const tab = this.activeTerminal
        return tab ? this.tools.quickCommandsFor(tab) : this.tools.quickCommands()
    }

    get groups (): string[] {
        return quickCommandGroups(this.allCommands)
    }

    get hasUngrouped (): boolean {
        return this.allCommands.some(command => !command.group?.trim())
    }

    get filteredCommands (): QuickCommand[] {
        if (this.selectedGroup && this.selectedGroup !== UNGROUPED_FILTER && !this.groups.includes(this.selectedGroup)) {
            this.selectedGroup = ''
        }
        const byGroup = filterQuickCommandsByGroup(this.allCommands, this.selectedGroup)
        const q = this.filter.trim().toLowerCase()
        if (!q) {
            return byGroup
        }
        return byGroup.filter(cmd =>
            cmd.name.toLowerCase().includes(q)
            || (cmd.group ?? '').toLowerCase().includes(q)
            || cmd.command.toLowerCase().includes(q),
        )
    }

    trackByIndex (index: number): number {
        return index
    }

    isSelected (command: QuickCommand): boolean {
        return quickCommandSelected(this.selection, command)
    }

    /** What is picked out among the commands of this session, whether the filter shows it or not */
    get selectedCommands (): QuickCommand[] {
        return pickedQuickCommands(this.selection, this.allCommands)
    }

    get selectedCount (): number {
        return this.selectedCommands.length
    }

    /** Whether the list as the filter leaves it is picked out entirely, there being something in it */
    get allShownSelected (): boolean {
        return everyQuickCommandSelected(this.selection, this.filteredCommands)
    }

    /** A click on a command runs it, or picks it out and unpicks it while commands are being picked out for a deletion together */
    itemClicked (command: QuickCommand): void {
        if (this.selecting) {
            toggleQuickCommandSelected(this.selection, command)
            return
        }
        this.run(command)
    }

    /** Deletes one quick command, asking first */
    async deleteOne (command: QuickCommand): Promise<void> {
        await this.tools.deleteQuickCommandAsked(this.activeTerminal, command)
        this.listChanged()
    }

    /** Starts picking quick commands out for a deletion together */
    startSelecting (): void {
        if (!this.allCommands.length) {
            return
        }
        this.selecting = true
        this.focusFilter()
    }

    /** Stops picking quick commands out, nothing being deleted */
    stopSelecting (): void {
        this.selecting = false
        this.selection.clear()
    }

    /** "Select all" over the list as the filter leaves it: all of it, or none of it once it is all picked out */
    toggleSelectAll (): void {
        pickQuickCommands(this.selection, this.filteredCommands, !this.allShownSelected)
    }

    /** Deletes every quick command picked out, asking once; the picking ends with them */
    async deleteSelected (): Promise<void> {
        const chosen = this.selectedCommands
        if (!chosen.length) {
            return
        }
        const removed = await this.tools.deleteQuickCommandsAsked(this.activeTerminal, chosen)
        if (removed) {
            this.stopSelecting()
        }
        this.listChanged()
    }

    /** What is picked out is kept only as far as it is still listed, and the picking ends with the last command */
    private forgetUnlisted (): void {
        if (!this.selection.size) {
            return
        }
        forgetUnlistedQuickCommands(this.selection, this.allCommands)
        if (this.selecting && !this.allCommands.length) {
            this.stopSelecting()
        }
    }

    /** The list is not what it was: the row the keyboard is on stays on a command, and so does what is picked out */
    private listChanged (): void {
        this.forgetUnlisted()
        this.onFilterChange()
        this.cdr.detectChanges()
    }

    preview (command: QuickCommand, maxLength = 80): string {
        return quickCommandPreview(command.command, maxLength)
    }

    onFilterChange (): void {
        const len = this.filteredCommands.length
        this.selectedIndex = len ? Math.min(Math.max(0, this.selectedIndex), len - 1) : 0
    }

    onSearchKeydown (event: KeyboardEvent): void {
        if (event.isComposing) {
            return
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            if (this.filter) {
                this.filter = ''
                this.onFilterChange()
            } else if (this.selecting) {
                this.stopSelecting()
            } else {
                this.filterInput?.nativeElement.blur()
                this.activeTerminal?.frontend?.focus()
            }
            return
        }
        const list = this.filteredCommands
        if (!list.length) {
            return
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault()
            this.selectedIndex = (this.selectedIndex + 1) % list.length
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            this.selectedIndex = (this.selectedIndex - 1 + list.length) % list.length
        } else if (this.selecting) {
            // Enter picks the row the keyboard is on out, in place of running it
            if (event.key === 'Enter') {
                event.preventDefault()
                toggleQuickCommandSelected(this.selection, list[this.selectedIndex])
            } else if (event.key === 'Delete' && !this.filter) {
                // Delete in a box with nothing to edit deletes what is picked out
                event.preventDefault()
                void this.deleteSelected()
            }
        } else if (event.key === 'Enter') {
            event.preventDefault()
            this.run(list[this.selectedIndex])
        }
    }

    run (command: QuickCommand): void {
        const target = this.activeTerminal
        this.tools.sendQuickCommand(command, target)
            .catch(() => null)
            .finally(() => {
                if (!document.querySelector('ngb-modal-window')) {
                    target?.frontend?.focus()
                }
            })
    }

    /** The menu of one command, where the pointer is: to run it, edit it, move it, or delete it */
    menu (event: MouseEvent, command: QuickCommand): void {
        this.tools.showQuickCommandMenu(event, this.activeTerminal, command)
    }

    startRecording (): void {
        this.tools.startCommandRecording(this.activeTerminal)
        this.cdr.detectChanges()
    }

    stopRecording (): void {
        this.tools.stopCommandRecording(this.recordingTab)
            .catch(() => null)
            .finally(() => { this.cdr.detectChanges() })
    }

    discardRecording (): void {
        this.tools.discardCommandRecording(this.recordingTab)
        this.cdr.detectChanges()
    }

    addCommand (): void {
        const group = this.selectedGroup && this.selectedGroup !== UNGROUPED_FILTER ? this.selectedGroup : undefined
        this.tools.openSaveQuickCommand(this.activeTerminal, group ? { group } : undefined)
            .catch(() => null)
            .finally(() => { this.cdr.detectChanges() })
    }

    startDrag (event: PointerEvent): void {
        if (this.layout.mode !== 'floating' || event.button !== 0) {
            return
        }
        event.preventDefault()
        const startX = event.clientX
        const startY = event.clientY
        const originX = this.layout.x
        const originY = this.layout.y
        this.beginPointerTrack(
            move => {
                this.layout = clampPanelLayout({
                    ...this.layout,
                    x: originX + (move.clientX - startX),
                    y: originY + (move.clientY - startY),
                }, window.innerWidth, window.innerHeight)
                this.cdr.detectChanges()
            },
            () => { this.saveLayout() },
        )
    }

    startFloatResize (event: PointerEvent): void {
        if (this.layout.mode !== 'floating' || event.button !== 0) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        const startX = event.clientX
        const startY = event.clientY
        const originW = this.layout.width
        const originH = this.layout.height
        this.beginPointerTrack(
            move => {
                this.layout = clampPanelLayout({
                    ...this.layout,
                    width: originW + (move.clientX - startX),
                    height: originH + (move.clientY - startY),
                }, window.innerWidth, window.innerHeight)
                this.cdr.detectChanges()
            },
            () => { this.saveLayout() },
        )
    }

    startDockResize (event: PointerEvent): void {
        if (this.layout.mode !== 'docked' || event.button !== 0) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        const startX = event.clientX
        const originW = this.layout.dockWidth
        this.beginPointerTrack(
            move => {
                this.layout = clampPanelLayout({
                    ...this.layout,
                    dockWidth: originW - (move.clientX - startX),
                }, window.innerWidth, window.innerHeight)
                this.cdr.detectChanges()
            },
            () => { this.saveLayout() },
        )
    }

    private beginPointerTrack (onMove: (event: PointerEvent) => void, onEnd: () => void): void {
        this.dragCleanup?.()
        const handleMove = (e: PointerEvent) => {
            this.zone.run(() => onMove(e))
        }
        let cleanup: () => void = () => undefined
        const handleUp = () => {
            cleanup()
            this.zone.run(() => onEnd())
        }
        cleanup = () => {
            window.removeEventListener('pointermove', handleMove)
            window.removeEventListener('pointerup', handleUp)
            window.removeEventListener('pointercancel', handleUp)
            this.dragCleanup = null
        }
        this.dragCleanup = cleanup
        window.addEventListener('pointermove', handleMove)
        window.addEventListener('pointerup', handleUp)
        window.addEventListener('pointercancel', handleUp)
    }

    /** Moves the host element between document.body (floating) and app-root .content-row (docked below tab bar) */
    private reparentHost (): void {
        const el = this.hostRef.nativeElement
        const dockParent = this.visible && this.layout.mode === 'docked'
            ? (document.querySelector('app-root .content-row') ?? document.querySelector('app-root > .window'))
            : null
        const targetParent = dockParent ?? document.body
        if (el.parentElement !== targetParent) {
            targetParent.appendChild(el)
        }
    }

    private readSavedLayout (): string | null {
        try {
            return window.localStorage.getItem(PANEL_LAYOUT_KEY)
        } catch {
            return null
        }
    }

    private saveLayout (): void {
        try {
            window.localStorage.setItem(PANEL_LAYOUT_KEY, JSON.stringify(this.layout))
        } catch {
            // ignore storage failures
        }
    }
}
