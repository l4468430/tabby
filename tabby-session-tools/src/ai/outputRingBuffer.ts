import { AnsiStripper } from '../logging/ansiStripper'

/** Default memory cap for one session's plain-text output ring buffer (2 MiB) */
export const DEFAULT_RING_BUFFER_BYTES = 2 * 1024 * 1024

export interface OutputLine {
    seq: number
    text: string
}

export interface OutputReadResult {
    fromSeq: number
    nextSeq: number
    text: string
    lineCount: number
    hasPartial: boolean
    truncated: boolean
}

export interface OutputSearchOptions {
    isRegex?: boolean
    caseSensitive?: boolean
    contextLines?: number
    maxMatches?: number
}

export interface OutputSearchMatch {
    seq: number
    line: string
    context: OutputLine[]
}

/**
 * Keeps a bounded, ANSI-stripped, line-indexed history of a terminal session's output so an AI
 * client can pull incremental chunks (`readAfter`), inspect the tail, or search for errors without
 * re-reading the entire scrollback.
 */
export class OutputRingBuffer {
    private stripper = new AnsiStripper()
    private lines: OutputLine[] = []
    private partial = ''
    private pendingCR = false
    private totalBytes = 0
    private nextSeqNum = 1
    private readonly maxBytes: number

    constructor (maxBytes = DEFAULT_RING_BUFFER_BYTES) {
        this.maxBytes = Math.max(4096, maxBytes)
    }

    /** Highest committed line sequence number (0 before the first newline) */
    get latestSeq (): number {
        return this.nextSeqNum - 1
    }

    /** Current incomplete trailing line (e.g. a shell prompt without a newline yet) */
    get currentPartial (): string {
        return this.partial
    }

    /** Number of committed lines currently retained */
    get size (): number {
        return this.lines.length
    }

    /** Feeds raw session bytes (UTF-8) into the ring buffer */
    append (data: Buffer | string): void {
        const plain = this.stripper.push(data)
        if (!plain) {
            return
        }
        for (const ch of plain) {
            if (ch === '\n') {
                this.pendingCR = false
                this.commitPartial()
            } else if (ch === '\r') {
                this.pendingCR = true
            } else if (ch === '\b') {
                if (this.pendingCR) {
                    this.pendingCR = false
                }
                if (this.partial.length > 0) {
                    this.partial = this.partial.slice(0, -1)
                }
            } else {
                if (this.pendingCR) {
                    // Lone CR followed by printable text rewrites the current line (progress bars, prompts)
                    this.partial = ''
                    this.pendingCR = false
                }
                this.partial += ch
                if (this.partial.length > 16384) {
                    this.commitPartial()
                }
            }
        }
    }

    /** Flushes any remaining UTF-8 bytes from the decoder */
    flush (): void {
        const tail = this.stripper.flush()
        if (tail) {
            this.append(tail)
        }
    }

    clear (): void {
        this.lines = []
        this.partial = ''
        this.pendingCR = false
        this.totalBytes = 0
    }

    /** Reads committed lines with `seq > afterSeq`, plus any non-empty trailing prompt line */
    readAfter (afterSeq = 0, maxLines = 200, maxChars = 16384): OutputReadResult {
        const startIdx = this.findFirstIndexAfter(afterSeq)
        const selected = this.lines.slice(startIdx)
        return this.packResult(selected, afterSeq, maxLines, maxChars)
    }

    /** Reads the last `maxLines` lines (including any trailing partial line) */
    tail (maxLines = 100, maxChars = 16384): OutputReadResult {
        const limit = Math.max(1, maxLines)
        const takeCommitted = this.partial ? Math.max(0, limit - 1) : limit
        const selected = takeCommitted > 0 ? this.lines.slice(-takeCommitted) : []
        const fromSeq = selected.length ? selected[0].seq - 1 : this.latestSeq
        return this.packResult(selected, fromSeq, limit, maxChars)
    }

    /** Searches retained lines (plus current partial line) for a substring or regular expression */
    search (pattern: string, options: OutputSearchOptions = {}): OutputSearchMatch[] {
        if (!pattern) {
            return []
        }
        const caseSensitive = !!options.caseSensitive
        const contextLines = Math.max(0, Math.min(10, Math.floor(options.contextLines ?? 2)))
        const maxMatches = Math.max(1, Math.min(100, Math.floor(options.maxMatches ?? 20)))

        let matcher: (text: string) => boolean = () => false
        if (options.isRegex) {
            let regex: RegExp | null = null
            try {
                regex = new RegExp(pattern, caseSensitive ? 'u' : 'iu')
            } catch {
                return []
            }
            const compiled = regex
            matcher = text => compiled.test(text)
        } else {
            const needle = caseSensitive ? pattern : pattern.toLowerCase()
            matcher = text => (caseSensitive ? text : text.toLowerCase()).includes(needle)
        }

        const all: OutputLine[] = this.partial
            ? [...this.lines, { seq: this.nextSeqNum, text: this.partial }]
            : this.lines
        const matches: OutputSearchMatch[] = []
        for (let i = 0; i < all.length && matches.length < maxMatches; i++) {
            if (matcher(all[i].text)) {
                const start = Math.max(0, i - contextLines)
                const end = Math.min(all.length, i + contextLines + 1)
                matches.push({
                    seq: all[i].seq,
                    line: all[i].text,
                    context: all.slice(start, end),
                })
            }
        }
        return matches
    }

    private commitPartial (): void {
        const text = this.partial
        this.partial = ''
        const line: OutputLine = { seq: this.nextSeqNum++, text }
        this.lines.push(line)
        this.totalBytes += text.length * 2 + 16
        while (this.totalBytes > this.maxBytes && this.lines.length > 1) {
            const dropped = this.lines.shift()!
            this.totalBytes -= dropped.text.length * 2 + 16
        }
    }

    private findFirstIndexAfter (afterSeq: number): number {
        if (!this.lines.length || afterSeq <= 0) {
            return 0
        }
        const firstSeq = this.lines[0].seq
        if (afterSeq < firstSeq) {
            return 0
        }
        const offset = afterSeq - firstSeq + 1
        return Math.min(this.lines.length, Math.max(0, offset))
    }

    private packResult (committed: OutputLine[], afterSeq: number, maxLines: number, maxChars: number): OutputReadResult {
        const lineLimit = Math.max(1, maxLines)
        const charLimit = Math.max(256, maxChars)
        let truncated = false
        let kept = committed
        if (kept.length > lineLimit) {
            kept = kept.slice(-lineLimit)
            truncated = true
        }
        const parts = kept.map(item => item.text)
        const hasPartial = this.partial.length > 0
        if (hasPartial) {
            parts.push(this.partial)
        }
        let text = parts.join('\n')
        if (text.length > charLimit) {
            text = text.slice(text.length - charLimit)
            truncated = true
        }
        return {
            fromSeq: kept.length ? kept[0].seq : afterSeq,
            nextSeq: this.latestSeq,
            text,
            lineCount: parts.length,
            hasPartial,
            truncated,
        }
    }
}
