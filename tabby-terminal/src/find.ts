/** How many earlier searches the find dialog offers */
export const FIND_HISTORY_LIMIT = 20

export type FindDirection = 'up' | 'down'

/** The settings of the find dialog, kept as `terminal.searchOptions` */
export interface FindOptions {
    regex: boolean
    caseSensitive: boolean
    /** The way "Find next" goes */
    direction: FindDirection
    /** Whether a search that is past the last result goes on from the first one */
    wrapAround: boolean
    /** Whether the highlights go when the dialog is closed; otherwise they stay until the next search */
    clearHighlightsOnClose: boolean
    /** Whether a search that finds nothing in the current tab goes on in the other ones */
    allTabs: boolean
    /**
     * Whether the dialog is modal: while it is open the keyboard stays in it, and the terminal and
     * the rest of the window wait for it to be closed. Otherwise the terminal can keep being used
     */
    modal: boolean
}

/** Where a search stands: the match it landed on, if any, how many were found, and whether there were more than are kept */
export interface FindState {
    resultIndex?: number
    resultCount: number
    /** Whether more matches were found than are kept, the last of them not being the last there is */
    capped?: boolean
}

/**
 * Whether a search in `direction` from the match that `state` stands on would be past the last
 * result, so that it could find anything only by going round. That is not known when there is no
 * match to stand on, or when more matches than are kept were found.
 */
export function pastLastResult (direction: FindDirection, state: FindState): boolean {
    const index = state.resultIndex ?? -1
    if (state.resultCount < 1 || index < 0 || state.capped) {
        return false
    }
    return direction === 'down' ? index >= state.resultCount - 1 : index <= 0
}

/** How the dialog shows where a search stands: "3 / 12", with a plus when more matches were found than are kept */
export function resultCounter (state: FindState): string {
    const index = state.resultIndex ?? -1
    const more = state.capped ? '+' : ''
    return index < 0 ? `${state.resultCount}${more}` : `${index + 1} / ${state.resultCount}${more}`
}

/**
 * The tabs a search through all of them goes to: the current one first, then the ones after it
 * and, going round, the ones before it; upwards, the ones before it first. Only what `searchable`
 * accepts is listed.
 */
export function tabsToSearch<T, S extends T> (tabs: T[], current: T, direction: FindDirection, searchable: (tab: T) => tab is S): S[]
export function tabsToSearch<T> (tabs: T[], current: T, direction: FindDirection, searchable: (tab: T) => boolean): T[]
export function tabsToSearch<T> (tabs: T[], current: T, direction: FindDirection, searchable: (tab: T) => boolean): T[] {
    const start = tabs.indexOf(current)
    const before = start < 0 ? [] : tabs.slice(0, start)
    const after = start < 0 ? tabs : tabs.slice(start + 1)
    const others = direction === 'down'
        ? [...after, ...before]
        : [...before.reverse(), ...after.reverse()]
    return [current, ...others].filter(searchable)
}

/** Puts a query on top of the history of searches, which has the latest first; a repeat moves up */
export function rememberQuery (history: readonly string[], query: string, limit = FIND_HISTORY_LIMIT): string[] {
    const term = query.trim()
    if (!term) {
        return [...history]
    }
    return [term, ...history.filter(x => x !== term)].slice(0, limit)
}

/** What the find dialog starts out with: the first line of what is selected in the terminal, else the last search */
export function initialQuery (selection: string, history: readonly string[]): string {
    const selected = selection.split(/\r?\n/).map(line => line.trim()).find(Boolean)
    if (selected) {
        return selected
    }
    return history.length ? history[0] : ''
}
