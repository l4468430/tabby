import { StringDecoder } from 'string_decoder'

const KEEP_IN_TEXT = new Set([0x0a, 0x0d, 0x09, 0x08])

/**
 * Removes ANSI escape sequences from a terminal output stream.
 *
 * Keeps plain text plus the control characters a log cares about (newline, carriage return, tab,
 * backspace). Safe to feed with arbitrary chunk boundaries: escape sequences and multi-byte
 * characters may be split across chunks.
 */
export class AnsiStripper {
    private decoder = new StringDecoder('utf8')
    private state: 'text' | 'esc' | 'escIntermediate' | 'csi' | 'string' | 'stringEsc' = 'text'

    /** Feeds a chunk of output, returns the plain text it contained */
    push (data: Buffer|string): string {
        const text = typeof data === 'string' ? data : this.decoder.write(data)
        return this.strip(text)
    }

    /** Returns whatever is left of an incomplete multi-byte character */
    flush (): string {
        return this.strip(this.decoder.end())
    }

    private strip (text: string): string {
        let out = ''
        let runStart = -1
        const flushRun = (end: number) => {
            if (runStart >= 0) {
                out += text.slice(runStart, end)
                runStart = -1
            }
        }

        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i)
            let keep = false
            switch (this.state) {
                case 'text':
                    if (code === 0x1b) {
                        this.state = 'esc'
                    } else if (code === 0x9b) { // 8-bit CSI
                        this.state = 'csi'
                    } else if (code === 0x90 || code === 0x9d || code === 0x9e || code === 0x9f) { // DCS, OSC, PM, APC
                        this.state = 'string'
                    } else {
                        keep = KEEP_IN_TEXT.has(code) || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f))
                    }
                    break
                case 'esc':
                    if (code === 0x5b) { // [
                        this.state = 'csi'
                    } else if (code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) { // ] P X ^ _
                        this.state = 'string'
                    } else if (code === 0x1b) {
                        // a new escape sequence starts here
                    } else if (code >= 0x20 && code <= 0x2f) { // ( ) # % etc, one more byte follows
                        this.state = 'escIntermediate'
                    } else {
                        this.state = 'text'
                    }
                    break
                case 'escIntermediate':
                    this.state = code === 0x1b ? 'esc' : 'text'
                    break
                case 'csi':
                    if (code === 0x1b) {
                        this.state = 'esc'
                    } else if (code >= 0x40 && code <= 0x7e) {
                        this.state = 'text'
                    } else {
                        // control characters embedded in a sequence are still executed
                        keep = code === 0x0a || code === 0x0d
                    }
                    break
                case 'string':
                    if (code === 0x07) {
                        this.state = 'text'
                    } else if (code === 0x1b) {
                        this.state = 'stringEsc'
                    }
                    break
                case 'stringEsc':
                    this.state = code === 0x5c ? 'text' : (code === 0x1b ? 'stringEsc' : 'esc')
                    break
            }
            if (keep) {
                if (runStart < 0) {
                    runStart = i
                }
            } else {
                flushRun(i)
            }
        }
        flushRun(text.length)
        return out
    }
}
