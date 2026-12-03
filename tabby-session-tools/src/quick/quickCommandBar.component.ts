import { Component, HostBinding, Input } from '@angular/core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import type { QuickCommand } from '../api'
import { SessionToolsService } from '../sessionTools.service'
import { filterQuickCommandsByGroup, quickCommandGroups, quickCommandPreview, UNGROUPED_FILTER } from './quickSend'

/**
 * A compact horizontal strip of clickable quick command buttons docked below a terminal pane,
 * above the compose bar. Supports filtering by group and adding a command on the spot.
 */
@Component({
    selector: 'session-tools-quick-command-bar',
    templateUrl: './quickCommandBar.component.pug',
    styleUrls: ['./quickCommandBar.component.scss'],
})
export class QuickCommandBarComponent {
    @Input() tab: BaseTerminalTabComponent<any>

    selectedGroup = ''
    readonly ungroupedFilter = UNGROUPED_FILTER

    constructor (public tools: SessionToolsService) { }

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

    addCommand (): void {
        this.tools.openSaveQuickCommand(this.tab, this.selectedGroup && this.selectedGroup !== UNGROUPED_FILTER ? { group: this.selectedGroup } : undefined).catch(() => null)
    }
}
