import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'

import { getSessionToolsConfig } from '../api'
import { ComposeHistory, KeyValueStorage, MemoryStorage } from './composeHistory'

const STORAGE_KEY = 'sessionTools.composeHistory'

/** window.localStorage, which refuses to work in a few setups; failing to persist must never break the app */
class LocalStorage implements KeyValueStorage {
    get (key: string): string | null {
        try {
            return window.localStorage.getItem(key)
        } catch {
            return null
        }
    }

    set (key: string, value: string): void {
        try {
            window.localStorage.setItem(key, value)
        } catch {
            // give up silently
        }
    }

    remove (key: string): void {
        try {
            window.localStorage.removeItem(key)
        } catch {
            // give up silently
        }
    }
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class ComposeHistoryService {
    private persistent = new LocalStorage()
    private volatile = new MemoryStorage()
    private histories = new Map<string, ComposeHistory>()

    constructor (private config: ConfigService) { }

    /** The compose bar history that applies to a profile */
    historyFor (profile: { id: string }): ComposeHistory {
        const compose = getSessionToolsConfig(this.config).compose
        const storage = compose.persistHistory ? this.persistent : this.volatile
        const scope = compose.historyScope === 'profile' ? profile.id : 'global'
        const key = `${compose.persistHistory ? 'persistent' : 'volatile'}:${scope}`
        let history = this.histories.get(key)
        if (!history) {
            history = new ComposeHistory(storage, compose.historyScope === 'profile' ? `${STORAGE_KEY}:${profile.id}` : STORAGE_KEY, compose.historySize)
            this.histories.set(key, history)
        }
        history.setLimit(compose.historySize)
        return history
    }

    /** Forgets every compose bar history, whichever scope it belongs to */
    clearAll (): void {
        for (const history of this.histories.values()) {
            history.clear()
        }
        this.histories.clear()
        try {
            for (const key of Object.keys(window.localStorage)) {
                if (key.startsWith(STORAGE_KEY)) {
                    window.localStorage.removeItem(key)
                }
            }
        } catch {
            // nothing else to clear
        }
    }
}
