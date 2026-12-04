import { Component, HostBinding, Input, OnDestroy, OnInit } from '@angular/core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { Subscription } from 'rxjs'

import type { QuickCommand } from '../api'
import { SessionToolsService } from '../sessionTools.service'
import { filterQuickCommandsByGroup, quickCommandGroups, quickCommandPreview, UNGROUPED_FILTER } from './quickSend'

/**
 * A compact horizontal strip of clickable quick command buttons docked below a terminal pane,
 * above the compose bar. Supports filtering by group, adding a command on the spot, and
 * recording the commands typed next as a new quick command.
 */
@Component({
    selector: 'session-tools-quick-command-bar',
    templateUrl: './quickCommandBar.component.pug',
    styleUrls: ['./quickCommandBar.component.scss'],
})
export class QuickCommandBarComponent implements OnInit, OnDestroy {
    @Input() tab: BaseTerminalTabComponent<any>

    selectedGroup = ''
    readonly ungroupedFilter = UNGROUPED_FILTER
    recording = false
    recordedCount = 0
    private recordingSubscription: Subscription

    constructor (public tools: SessionToolsService) {
        this.recordingSubscription = this.tools.commandRecordingChanged$.subscribe(tab => {
            if (tab === this.tab) {
                this.refreshRecording()
            }
        })
    }

    ngOnInit (): void {
        this.refreshRecording()
    }

    ngOnDestroy (): void {
        this.recordingSubscription.unsubscribe()
    }

    /** Reads the tab's recording state, which may have begun before this bar was shown */
    private refreshRecording (): void {
        this.recording = this.tools.isRecordingCommands(this.tab)
        this.recordedCount = this.tools.recordedCommandCount(this.tab)
    }

    @HostBinding('class.d-none') get hidden (): boolean {
        return !this.tools.quickCommandBarEnabledFor(this.tab)
    }

    get allCommands (): QuickCommand[] {
        return this.tools.quickCommandsFor(this.tab)
    }

    get groups (): string[] {
        return quickCommandGroups(this.allCommands)
    }

    get hasUngrouped (): boolean {
        return this.allCommands.some(command => !command.group?.trim())
    }

    get visibleCommands (): QuickCommand[] {
        if (this.selectedGroup && this.selectedGroup !== UNGROUPED_FILTER && !this.groups.includes(this.selectedGroup)) {
            this.selectedGroup = ''
        }
        return filterQuickCommandsByGroup(this.allCommands, this.selectedGroup)
    }

    preview (command: QuickCommand): string {
        return quickCommandPreview(command.command, 100)
    }

    run (command: QuickCommand): void {
        this.tools.sendQuickCommand(command, this.tab)
            .catch(() => null)
            .finally(() => {
                // Hand focus back to the terminal so pressing Space/Enter does not re-click the button
                if (!document.querySelector('ngb-modal-window')) {
                    this.tab.frontend?.focus()
                }
            })
    }

    /** The menu of one command, where the pointer is: to run it, edit it, move it, or delete it */
    menu (event: MouseEvent, command: QuickCommand): void {
        this.tools.showQuickCommandMenu(event, this.tab, command)
    }

    toggleRecord (): void {
        if (this.recording) {
            this.tools.stopCommandRecording(this.tab).catch(() => null)
        } else {
            this.tools.startCommandRecording(this.tab)
        }
    }

    addCommand (): void {
        this.tools.openSaveQuickCommand(this.tab, this.selectedGroup && this.selectedGroup !== UNGROUPED_FILTER ? { group: this.selectedGroup } : undefined).catch(() => null)
    }
}
