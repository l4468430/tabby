import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'

import type { QuickCommand } from '../api'
import { QuickCommandModalComponent, QuickCommandModalResult } from './quickCommandModal.component'

export interface QuickCommandEditorOptions {
    /** What the dialog is called; "Quick command" when not given */
    title?: string
    /** Groups that exist, offered to the group field */
    existingGroups?: string[]
    /** Whether the command may be saved onto the profile instead of with every session */
    allowDestination?: boolean
    canSaveToProfile?: boolean
    profileName?: string
    destination?: 'global' | 'profile'
}

/**
 * Opens the dialog that creates or edits one quick command, with what it starts out from. What is
 * confirmed, or null when the dialog is dismissed. Where the command is kept is left to the caller.
 */
export async function askQuickCommand (
    ngbModal: NgbModal,
    command: QuickCommand,
    options: QuickCommandEditorOptions = {},
): Promise<QuickCommandModalResult | null> {
    const modal = ngbModal.open(QuickCommandModalComponent, { scrollable: true })
    const instance = modal.componentInstance as QuickCommandModalComponent
    instance.title = options.title ?? _('Quick command')
    instance.command = { ...command }
    instance.existingGroups = options.existingGroups ?? []
    instance.allowDestination = !!options.allowDestination
    instance.canSaveToProfile = !!options.canSaveToProfile
    instance.profileName = options.profileName ?? ''
    if (options.destination) {
        instance.destination = options.destination
    }
    return modal.result.catch(() => null)
}
