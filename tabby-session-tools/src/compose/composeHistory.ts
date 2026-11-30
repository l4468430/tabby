/** The little bit of storage a history needs */
export interface KeyValueStorage {
    get: (key: string) => string | null
    set: (key: string, value: string) => void
    remove: (key: string) => void
}

/** Keeps values in memory only, for histories that should not outlive the app */
export class MemoryStorage implements KeyValueStorage {
    private values = new Map<string, string>()

    get (key: string): string | null {
        return this.values.get(key) ?? null
    }

    set (key: string, value: string): void {
        this.values.set(key, value)
    }

    remove (key: string): void {
        this.values.delete(key)
    }
}

/**
 * The texts sent from the compose bar, newest first.
 *
 * The storage is read on every use, so histories that share a storage and a key always agree.
 * A limit of 0 or less disables the history.
 */
export class ComposeHistory {
    constructor (
        private storage: KeyValueStorage,
        private key: string,
        private limit: number,
    ) { }

    /** Newest entry first */
    entries (): string[] {
        return this.load()
    }

    /** Puts a text on top; empty texts are ignored, repeats move up instead of duplicating */
    add (text: string): void {
        const entry = text.trim()
        if (!entry || this.limit <= 0) {
            return
        }
        const items = this.load().filter(x => x !== entry)
        items.unshift(entry)
        this.save(items.slice(0, this.limit))
    }

    clear (): void {
        this.storage.remove(this.key)
    }

    setLimit (limit: number): void {
        this.limit = limit
        const items = this.load()
        if (items.length > Math.max(0, limit)) {
            this.save(items.slice(0, Math.max(0, limit)))
        }
    }

    private load (): string[] {
        let stored: unknown = null
        try {
            stored = JSON.parse(this.storage.get(this.key) ?? '[]')
        } catch {
            stored = null
        }
        if (!Array.isArray(stored)) {
            return []
        }
        return stored.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, Math.max(0, this.limit))
    }

    private save (items: string[]): void {
        if (items.length) {
            this.storage.set(this.key, JSON.stringify(items))
        } else {
            this.storage.remove(this.key)
        }
    }
}

/**
 * Whether an arrow key in the compose box goes through the history or moves the caret.
 *
 * In a text of one line the arrows always go through the history. In several lines they move the
 * caret, as in any text box, except where there is no line left to move to: Up on the first line,
 * Down on the last one. An entry taken from the history is shown with the caret at its end, and
 * `recalled` says the text still is that entry; there the arrows keep going through the history,
 * so that several entries in a row can be looked through without first walking up their lines,
 * until the caret is moved or the text edited.
 */
export function arrowBrowsesHistory (upward: boolean, text: string, selectionStart: number, selectionEnd: number, recalled: boolean): boolean {
    if (!text.includes('\n')) {
        return true
    }
    if (recalled && selectionStart === text.length && selectionEnd === text.length) {
        return true
    }
    if (upward) {
        return !text.slice(0, selectionStart).includes('\n')
    }
    return !text.slice(selectionEnd).includes('\n')
}
