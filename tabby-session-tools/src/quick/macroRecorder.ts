import { DEFAULT_QUICK_LINE_DELAY_MS } from './quickSend'

const PASSWORD_PROMPT_RE = /\b(?:password|passphrase|passcode|pin)\b[^:\r\n]{0,64}:\s*$/i

export interface MacroRecorderCallbacks {
    /** Reads the current command line from the terminal screen when Tab completion or Up-arrow recall dirtied wire tracking */
    readScreenLine?: () => string | null
    /** Returns true when the terminal cursor line looks like a password prompt */
    isPasswordPrompt?: () => boolean
    /** Returns true when a full-screen alternate-screen app (vim, top, etc.) is active */
    isAlternateScreen?: () => boolean
    now?: () => number
}

export interface MacroRecordingResult {
    commands: string[]
    commandText: string
    lineByLine: boolean
    lineDelayMs: number
}

/** Heuristic check for terminal lines asking for a password/passphrase */
export function isLikelyPasswordPrompt (screenLine: string): boolean {
    return PASSWORD_PROMPT_RE.test(screenLine)
}

/**
 * Records a sequence of commands submitted in a terminal so they can be saved as a reusable
 * multi-line quick command. Handles backspace edits, Ctrl-C/Ctrl-U discards, bracketed paste,
 * Tab completion / Up-arrow recall via screen fallback, alt-screen suppression, and password prompts.
 */
export class MacroRecorder {
    private recording = false
    private pending = ''
    private dirty = false
    private commands: string[] = []
    private timestamps: number[] = []

    constructor (private callbacks: MacroRecorderCallbacks = {}) { }

    get active (): boolean {
        return this.recording
    }

    get count (): number {
        return this.commands.length
    }

    get recordedCommands (): readonly string[] {
        return this.commands
    }

    start (): void {
        this.recording = true
        this.pending = ''
        this.dirty = false
        this.commands = []
        this.timestamps = []
    }

    stop (): MacroRecordingResult {
        this.recording = false
        const commands = [...this.commands]
        this.pending = ''
        this.dirty = false
        this.commands = []
        this.timestamps = []
        return {
            commands,
            commandText: commands.join('\n'),
            lineByLine: commands.length > 1,
            lineDelayMs: DEFAULT_QUICK_LINE_DELAY_MS,
        }
    }

    discard (): void {
        this.recording = false
        this.pending = ''
        this.dirty = false
        this.commands = []
        this.timestamps = []
    }

    /** Feeds raw UTF-8 terminal input; returns any commands committed by Enter in this chunk */
    feed (data: string): string[] {
        if (!this.recording || this.callbacks.isAlternateScreen?.()) {
            return []
        }
        const added: string[] = []
        const now = this.callbacks.now ?? (() => Date.now())

        for (let i = 0; i < data.length; i++) {
            const char = data[i]
            if (char === '\r') {
                const masked = this.callbacks.isPasswordPrompt?.() ?? false
                let line = ''
                if (!masked) {
                    if (!this.dirty && this.pending.trim()) {
                        line = this.pending.trim()
                    } else if (this.dirty) {
                        line = (this.callbacks.readScreenLine?.() ?? '').trim()
                    }
                }
                this.pending = ''
                this.dirty = false
                if (line) {
                    this.commands.push(line)
                    this.timestamps.push(now())
                    added.push(line)
                }
                continue
            }
            if (char === '\x7f' || char === '\b') {
                this.pending = this.pending.slice(0, -1)
                continue
            }
            if (char === '\x03' || char === '\x15') {
                this.pending = ''
                this.dirty = false
                continue
            }
            if (char === '\x1b') {
                // Bracketed paste start/end markers do not disturb the text being typed/pasted
                if (data.startsWith('\x1b[200~', i) || data.startsWith('\x1b[201~', i)) {
                    i += 5
                    continue
                }
                this.pending = ''
                this.dirty = true
                if (data[i + 1] === '[') {
                    const end = data.slice(i + 2).search(/[\x40-\x7e]/)
                    i += end === -1 ? data.length : end + 2
                } else if (data[i + 1] === 'O') {
                    i += 2
                }
                continue
            }
            if (char === '\t') {
                this.dirty = true
                continue
            }
            if (char === '\n' || char < ' ') {
                continue
            }
            this.pending += char
        }
        return added
    }
}
