import type { QuickCommand } from '../api'
import { quickCommandKey } from './quickCommandList'

/**
 * The quick commands picked out in the panel for a deletion together are kept as what tells them
 * apart, everywhere: what they hold. So two that hold the same are picked out together.
 */

/** Whether a quick command is picked out */
export function quickCommandSelected (selection: Set<string>, command: QuickCommand): boolean {
    return selection.has(quickCommandKey(command))
}

/** Picks a quick command out, or unpicks it when it is picked out; tells whether it is picked out now */
export function toggleQuickCommandSelected (selection: Set<string>, command: QuickCommand): boolean {
    const key = quickCommandKey(command)
    if (selection.has(key)) {
        selection.delete(key)
        return false
    }
    selection.add(key)
    return true
}

/** The quick commands of a list that are picked out */
export function pickedQuickCommands (selection: Set<string>, commands: readonly QuickCommand[]): QuickCommand[] {
    return commands.filter(command => quickCommandSelected(selection, command))
}

/** Whether every one of a list is picked out, which is so for none of an empty list */
export function everyQuickCommandSelected (selection: Set<string>, commands: readonly QuickCommand[]): boolean {
    return commands.length > 0 && commands.every(command => quickCommandSelected(selection, command))
}

/**
 * Picks every one of a list out, or unpicks them all. What is picked out and is not in the list
 * stays as it is: the list may be what a filter leaves of the commands.
 */
export function pickQuickCommands (selection: Set<string>, commands: readonly QuickCommand[], picked: boolean): void {
    for (const command of commands) {
        if (picked) {
            selection.add(quickCommandKey(command))
        } else {
            selection.delete(quickCommandKey(command))
        }
    }
}

/**
 * Forgets what is picked out and is no longer among `commands`, as after a deletion or a change of
 * session. Tells whether anything was forgotten.
 */
export function forgetUnlistedQuickCommands (selection: Set<string>, commands: readonly QuickCommand[]): boolean {
    const listed = new Set(commands.map(quickCommandKey))
    let forgotten = false
    for (const key of selection) {
        if (!listed.has(key)) {
            selection.delete(key)
            forgotten = true
        }
    }
    return forgotten
}
