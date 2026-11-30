/** The storage a history needs; window.localStorage or an in-memory stand-in */
export interface KeyValueStorage {
    get: (key: string) => string | null
    set: (key: string, value: string) => void
    remove: (key: string) => void
}

export interface CommandEntry {
    command: string
    /** When Enter was pressed */
    at: number
    /** The profile the command was typed into */
    session: string
}

/**
 * Follows what is typed into a terminal and hands out the line whenever Enter arrives.
 *
 * Only what goes over the wire is seen, so a line recalled with the arrow keys is not known:
 * an arrow key empties what was collected, and the Enter that runs the recalled command adds
 * nothing. Control characters other than backspace are ignored; Ctrl-C and Ctrl-U discard the line.
 */
export class CommandRecorder {
    private pending = ''
    private altered = false

    /**
     * Whether the line was changed by more than typing and backspace since the last Enter or
     * Ctrl-C: completed on tab, recalled with the arrow keys, and the like. What is on the
     * screen is then not what was typed.
     */
    get dirty (): boolean {
        return this.altered
    }

    feed (data: string): string | null {
        for (let i = 0; i < data.length; i++) {
            const char = data[i]
            if (char === '\r') {
                const line = this.pending
                this.pending = ''
                this.altered = false
                if (line.trim()) {
                    return line
                }
                continue
            }
            if (char === '\x7f' || char === '\b') {
                this.pending = this.pending.slice(0, -1)
                continue
            }
            if (char === '\x03' || char === '\x15' || char === '\x1b') {
                // Ctrl-C, Ctrl-U, or an escape sequence such as an arrow key: the line is no longer what was typed
                this.pending = ''
                // Ctrl-C ends the line the way Enter does, a new prompt coming after it
                this.altered = char !== '\x03'
                if (char === '\x1b' && data[i + 1] === '[') {
                    const end = data.slice(i + 2).search(/[\x40-\x7e]/)
                    i += end === -1 ? data.length : end + 2
                }
                continue
            }
            if (char === '\n') {
                continue
            }
            if (char === '\t') {
                // the shell completes on tab
                this.altered = true
                continue
            }
            if (char < ' ') {
                continue
            }
            this.pending += char
        }
        return null
    }

    /** What was typed so far without Enter */
    get current (): string {
        return this.pending
    }
}

/** The commands typed into terminals, newest first, kept in a storage */
export class CommandHistory {
    constructor (
        private storage: KeyValueStorage,
        private key: string,
        private limit: number,
    ) { }

    entries (): CommandEntry[] {
        let stored: unknown = null
        try {
            stored = JSON.parse(this.storage.get(this.key) ?? '[]')
        } catch {
            stored = null
        }
        if (!Array.isArray(stored)) {
            return []
        }
        return stored.filter((item): item is CommandEntry => !!item && typeof item.command === 'string' && item.command.length > 0)
            .slice(0, Math.max(0, this.limit))
    }

    add (entry: CommandEntry): void {
        if (!entry.command.trim() || this.limit <= 0) {
            return
        }
        const items = this.entries().filter(item => !(item.command === entry.command && item.session === entry.session))
        items.unshift(entry)
        this.storage.set(this.key, JSON.stringify(items.slice(0, this.limit)))
    }

    clear (): void {
        this.storage.remove(this.key)
    }
}
