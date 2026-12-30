import { AnsiStripper } from '../logging/ansiStripper'

/** Default memory cap for one session's plain-text output ring buffer (2 MiB) */
export const DEFAULT_RING_BUFFER_BYTES = 2 * 1024 * 1024
/** The longest unfinished line kept before it is committed as it stands, in UTF-16 units */
const MAX_PARTIAL_CHARS = 16384

export interface OutputLine {
    seq: number
    text: string
}

export interface OutputReadResult {
    fromSeq: number
    nextSeq: number
    text: string
    lineCount: number
    /** Whether the text ends with a line that is not finished yet, such as a prompt */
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
 *
 * Sequence numbers count changes, not only lines: a line committed is one, and so is the last
 * line of all being altered while it is still unfinished, as a prompt is while a command is typed
 * at it. A reader that passes back the `nextSeq` it was given therefore gets exactly what came
 * since: the unfinished line when it changed, and not the same prompt over and over.
 */
export class OutputRingBuffer {
    private stripper = new AnsiStripper()
    private lines: OutputLine[] = []
    private partial = ''
    private pendingCR = false
    private totalBytes = 0
    /** The sequence number of the latest change */
    private seq = 0
    /** The change after which the unfinished line last took its present shape; 0 while there is none */
    private partialSeq = 0
    private readonly maxBytes: number

    constructor (maxBytes = DEFAULT_RING_BUFFER_BYTES) {
        this.maxBytes = Math.max(4096, maxBytes)
    }

    /** Sequence number of the latest change: the last line committed, or the last time the unfinished line altered */
    get latestSeq (): number {
        return this.seq
    }

    /** Current incomplete trailing line (e.g. a shell prompt without a newline yet) */
    get currentPartial (): string {
        return this.partial
    }

    /** Sequence number of the change that left the unfinished line as it is; 0 while there is none */
    get unfinishedLineSeq (): number {
        return this.partial ? this.partialSeq : 0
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
        // Whether the unfinished line took text or lost some since it was last committed; it counts
        // as altered then, and only then
        let altered = false
        let at = 0
        while (at < plain.length) {
            // Up to the next newline, carriage return or backspace the text goes on in one piece
            let stop = plain.length
            for (let i = at; i < plain.length; i++) {
                const code = plain.charCodeAt(i)
                if (code === 10 || code === 13 || code === 8) {
                    stop = i
                    break
                }
            }
            if (stop > at) {
                if (this.pendingCR) {
                    // Lone CR followed by printable text rewrites the current line (progress bars, prompts)
                    this.partial = ''
                    this.pendingCR = false
                }
                let text = plain.slice(at, stop)
                // What does not fit in the longest line kept is committed in pieces, as it went on past it a character at a time
                while (text) {
                    const room = MAX_PARTIAL_CHARS + 1 - this.partial.length
                    if (text.length < room) {
                        this.partial += text
                        break
                    }
                    this.partial += text.slice(0, room)
                    text = text.slice(room)
                    this.commitPartial()
                }
                altered = this.partial.length > 0
            }
            if (stop === plain.length) {
                break
            }
            const code = plain.charCodeAt(stop)
            if (code === 10) {
                this.pendingCR = false
                this.commitPartial()
                altered = false
            } else if (code === 13) {
                this.pendingCR = true
            } else if (this.pendingCR) {
                this.pendingCR = false
            }
            if (code === 8 && this.partial.length > 0) {
                this.partial = this.partial.slice(0, -1)
                altered = true
            }
            at = stop + 1
        }
        if (altered && this.partial) {
            this.partialSeq = ++this.seq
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
        this.seq = 0
        this.partialSeq = 0
    }

    /**
     * Reads what changed after `afterSeq`: the lines committed since, and the unfinished line when
     * it altered since, as a prompt does while a command is typed at it. A prompt that has not
     * changed is not gone through again.
     */
    readAfter (afterSeq = 0, maxLines = 200, maxChars = 16384): OutputReadResult {
        const startIdx = this.findFirstIndexAfter(afterSeq)
        const selected = this.lines.slice(startIdx)
        return this.packResult(selected, afterSeq, maxLines, maxChars, this.unfinishedLineSeq > afterSeq)
    }

    /** Reads the last `maxLines` lines (including any trailing partial line) */
    tail (maxLines = 100, maxChars = 16384): OutputReadResult {
        const limit = Math.max(1, maxLines)
        const takeCommitted = this.partial ? Math.max(0, limit - 1) : limit
        const selected = takeCommitted > 0 ? this.lines.slice(-takeCommitted) : []
        const fromSeq = selected.length ? selected[0].seq - 1 : this.latestSeq
        return this.packResult(selected, fromSeq, limit, maxChars, true)
    }

    /**
     * The committed line `offset` places after the first one with a sequence number above
     * `afterSeq`; null when there is none. It lets one line be looked at without reading the rest.
     */
    lineAfter (afterSeq: number, offset = 0): OutputLine | null {
        const index = this.findFirstIndexAfter(afterSeq) + Math.max(0, offset)
        return this.lines[index] ?? null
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
            ? [...this.lines, { seq: this.unfinishedLineSeq, text: this.partial }]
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
        // One string, flat: the line went on in pieces, each piece a string holding the one before,
        // and a line kept as such a tree costs many times its text. Slicing a whole string gives the
        // same string made one piece, in V8 at least; where it does not, the line is only kept as it was
        const text = this.partial.length > 1 ? this.partial.slice(0) : this.partial
        this.partial = ''
        const line: OutputLine = { seq: ++this.seq, text }
        this.lines.push(line)
        this.totalBytes += text.length * 2 + 16
        while (this.totalBytes > this.maxBytes && this.lines.length > 1) {
            const dropped = this.lines.shift()!
            this.totalBytes -= dropped.text.length * 2 + 16
        }
    }

    /** Index of the first retained line with a sequence number above `afterSeq`. The numbers have gaps, each change to the unfinished line taking one, so the lines are gone through by halves */
    private findFirstIndexAfter (afterSeq: number): number {
        let low = 0
        let high = this.lines.length
        while (low < high) {
            const middle = (low + high) >> 1
            if (this.lines[middle].seq <= afterSeq) {
                low = middle + 1
            } else {
                high = middle
            }
        }
        return low
    }

    private packResult (committed: OutputLine[], afterSeq: number, maxLines: number, maxChars: number, withUnfinished: boolean): OutputReadResult {
        const lineLimit = Math.max(1, maxLines)
        const charLimit = Math.max(256, maxChars)
        let truncated = false
        let kept = committed
        if (kept.length > lineLimit) {
            kept = kept.slice(-lineLimit)
            truncated = true
        }
        const parts = kept.map(item => item.text)
        const hasPartial = withUnfinished && this.partial.length > 0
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
