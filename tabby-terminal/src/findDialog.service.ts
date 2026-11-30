import { Injectable } from '@angular/core'
import { FIND_HISTORY_LIMIT, FindState, rememberQuery } from './find'

/** Where the history of searches is kept between runs */
const HISTORY_KEY = 'terminalSearchHistory'

function loadHistory (): string[] {
    try {
        const stored: unknown = JSON.parse(window.localStorage[HISTORY_KEY] ?? '[]')
        if (Array.isArray(stored)) {
            return stored.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, FIND_HISTORY_LIMIT)
        }
    } catch {
        // nothing usable was stored; start over
    }
    return []
}

/**
 * What the find dialogs of the terminal tabs share: the text to find and the searches before it.
 * A search through all tabs also leaves here where it stands for the dialog of the tab it moves to.
 */
@Injectable({ providedIn: 'root' })
export class FindDialogService {
    /** What is being looked for, the same in every tab */
    query = ''

    /** Earlier searches, the latest first */
    history: string[] = loadHistory()

    /** Where the search stands, for the dialog that is about to open in another tab */
    handover: FindState | null = null

    remember (query: string): void {
        this.history = rememberQuery(this.history, query)
        try {
            window.localStorage[HISTORY_KEY] = JSON.stringify(this.history)
        } catch {
            // the history will last this run only
        }
    }
}
