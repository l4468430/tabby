/**
 * Holds terminal output back line by line, so that a whole line can be changed before it is
 * written: a timestamp can be put in front of it and keywords can be colored.
 *
 * Only plain text and SGR (color) sequences are held back. Anything that moves the cursor or
 * otherwise addresses the screen (a lone carriage return, cursor movement, erasing, other escape
 * sequences) lets the buffered text through unchanged first, so full-screen programs are never
 * rewritten. A line that is not finished by a newline is let through unchanged after a short delay.
 */
export interface LineProcessorOptions {
    /** Text to put in front of every finished line */
    linePrefix?: () => string
    /** Changes a finished line, e.g. to color keywords */
    transformLine?: (line: string) => string
    /** How long an unfinished line is held back, in milliseconds */
    flushDelay?: number
    /** Lines longer than this are let through unchanged */
    maxLineLength?: number
    /** While this returns true, everything passes through untouched */
    bypassed?: () => boolean
    /**
     * Whether the output that arrives first starts a new line. False when the cursor is in the
     * middle of a line, e.g. behind a prompt that was written before processing began.
     * Defaults to true.
     */
    startsAtLineStart?: boolean
}

const ESC = 0x1b
const LF = 0x0a
const CR = 0x0d
const TAB = 0x09

function isSgr (sequence: string): boolean {
    return sequence.charCodeAt(1) === 0x5b && sequence.charCodeAt(sequence.length - 1) === 0x6d
}

/** Returns the offset just past the escape sequence starting at `start`, or -1 when it is cut off */
function sequenceEnd (text: string, start: number): number {
    if (start + 1 >= text.length) {
        return -1
    }
    const kind = text.charCodeAt(start + 1)
    if (kind === 0x5b) { // CSI: parameters and intermediates, then a final byte
        let i = start + 2
        while (i < text.length) {
            const code = text.charCodeAt(i)
            if (code >= 0x40 && code <= 0x7e) {
                return i + 1
            }
            if (code === ESC || code < 0x20 || code > 0x3f) {
                // not a sequence after all
                return i
            }
            i++
        }
        return -1
    }
    if (kind === 0x5d || kind === 0x50 || kind === 0x58 || kind === 0x5e || kind === 0x5f) { // OSC, DCS, SOS, PM, APC: string until BEL or ESC
        for (let i = start + 2; i < text.length; i++) {
            const code = text.charCodeAt(i)
            if (code === 0x07) {
                return i + 1
            }
            if (code === ESC) {
                return i + 1 < text.length ? i + 2 : -1
            }
        }
        return -1
    }
    if (kind >= 0x20 && kind <= 0x2f) { // ( ) # % etc: one more byte follows
        return start + 3 <= text.length ? start + 3 : -1
    }
    return start + 2
}

export class LineProcessor {
    private pieces: string[] = []
    private buffered = 0
    private carry = ''
    private atLineStart: boolean
    private pendingCR = false
    private timer: ReturnType<typeof setTimeout> | null = null
    private flushDelay: number
    private maxLineLength: number

    constructor (private options: LineProcessorOptions, private emit: (text: string) => void) {
        this.flushDelay = options.flushDelay ?? 10
        this.maxLineLength = options.maxLineLength ?? 64 * 1024
        this.atLineStart = options.startsAtLineStart ?? true
    }

    /** Applies new settings; whatever is held back right now is kept */
    setOptions (options: LineProcessorOptions): void {
        this.options = options
        this.flushDelay = options.flushDelay ?? 10
        this.maxLineLength = options.maxLineLength ?? 64 * 1024
    }

    /** Feeds decoded output */
    push (input: string): void {
        if (this.options.bypassed?.()) {
            this.release()
            this.emit(input)
            return
        }
        const text = this.carry + input
        this.carry = ''
        // control characters and non-color sequences are collected and written in one go
        let verbatim: string|null = null
        const writeVerbatim = () => {
            if (verbatim !== null) {
                this.emit(verbatim)
                verbatim = null
            }
        }

        let i = 0
        while (i < text.length) {
            const code = text.charCodeAt(i)
            if (this.pendingCR && code !== LF) {
                // the carriage return was not half of a line ending after all
                writeVerbatim()
                this.release()
            }
            if (code === ESC) {
                const end = sequenceEnd(text, i)
                if (end < 0) {
                    // the sequence continues in the next chunk
                    this.carry = text.slice(i)
                    break
                }
                const sequence = text.slice(i, end)
                if (isSgr(sequence)) {
                    writeVerbatim()
                    this.append(sequence)
                } else {
                    this.release()
                    verbatim = (verbatim ?? '') + sequence
                }
                i = end
                continue
            }
            if (code === LF) {
                writeVerbatim()
                this.completeLine()
                if (this.pendingCR) {
                    this.pendingCR = false
                    this.emit('\r\n')
                } else {
                    this.emit('\n')
                }
                i++
                continue
            }
            if (code === CR) {
                // most lines end with CR LF: wait for the next character before deciding
                writeVerbatim()
                this.cancelTimer()
                this.pendingCR = true
                i++
                continue
            }
            if (code === TAB || (code >= 0x20 && code !== 0x7f)) {
                writeVerbatim()
                this.append(text[i])
                i++
                continue
            }
            // any other control character: backspace, bell, ...
            this.release()
            verbatim = (verbatim ?? '') + text[i]
            i++
        }
        writeVerbatim()
        if ((this.buffered > 0 || this.pendingCR) && this.timer === null) {
            this.timer = setTimeout(() => {
                this.timer = null
                this.release()
            }, this.flushDelay)
        }
    }

    /** Writes out whatever is held back, unchanged */
    release (): void {
        this.cancelTimer()
        if (this.pendingCR) {
            this.pendingCR = false
            this.releaseLine()
            this.emit('\r')
            return
        }
        this.releaseLine()
    }

    /** Whether anything is being held back right now */
    get holding (): boolean {
        return this.buffered > 0 || this.pendingCR
    }

    private cancelTimer (): void {
        if (this.timer !== null) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    private append (text: string): void {
        this.pieces.push(text)
        this.buffered += text.length
        if (this.buffered > this.maxLineLength) {
            this.releaseLine()
        }
    }

    /** Writes out a line that was not finished, unchanged */
    private releaseLine (): void {
        if (this.buffered > 0) {
            this.emit(this.pieces.join(''))
            this.pieces = []
            this.buffered = 0
            this.atLineStart = false
        }
    }

    /** Finishes the line being assembled: prefix, changes, then the newline is written by the caller */
    private completeLine (): void {
        this.cancelTimer()
        if (this.buffered > 0) {
            let line = this.pieces.join('')
            if (this.atLineStart) {
                line = (this.options.linePrefix?.() ?? '') + (this.options.transformLine?.(line) ?? line)
            }
            this.emit(line)
            this.pieces = []
            this.buffered = 0
        }
        this.atLineStart = true
    }
}
