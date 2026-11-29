import { closeSync, openSync, readSync, statSync } from 'fs'
import { StringDecoder } from 'string_decoder'

/**
 * Reads a growing file piece by piece, remembering where it stopped.
 *
 * Used to follow a log that is being written: every call to [[read]] returns what was appended
 * since the previous one, at most `chunkSize` bytes, so a large file is loaded without blocking.
 */
export class FileTailer {
    private offset = 0
    private exhausted = true
    private decoder = new StringDecoder('utf8')
    private file: string

    constructor (filePath: string, private chunkSize = 256 * 1024) {
        this.file = filePath
    }

    get filePath (): string {
        return this.file
    }

    /** How many bytes of the file have been handed out */
    get position (): number {
        return this.offset
    }

    /** Whether the last read stopped before the end of the file */
    get pending (): boolean {
        return !this.exhausted
    }

    /** Shows another file instead, starting over like [[reset]] does */
    setFile (filePath: string, tailBytes = 0): void {
        this.file = filePath
        this.reset(tailBytes)
    }

    /**
     * Starts over: at the beginning, or at the first complete line within the last `tailBytes`
     * of the file. A file that is missing counts as empty.
     */
    reset (tailBytes = 0): void {
        this.decoder = new StringDecoder('utf8')
        const size = this.size() ?? 0
        this.offset = tailBytes > 0 && size > tailBytes ? size - tailBytes : 0
        if (this.offset > 0) {
            this.skipToLineStart()
        }
    }

    /**
     * The text appended since the last call, '' when there is nothing new and null when the file
     * is missing right now. A file that got shorter than what was read starts over.
     */
    read (): string | null {
        const size = this.size()
        if (size === null) {
            return null
        }
        if (size < this.offset) {
            // replaced by a shorter file or truncated
            this.reset()
        }
        if (size === this.offset) {
            return ''
        }
        const length = Math.min(size - this.offset, this.chunkSize)
        const buffer = Buffer.alloc(length)
        const fd = openSync(this.file, 'r')
        let read = 0
        try {
            while (read < length) {
                const count = readSync(fd, buffer, read, length - read, this.offset + read)
                if (count === 0) {
                    break
                }
                read += count
            }
        } finally {
            closeSync(fd)
        }
        this.offset += read
        this.exhausted = this.offset >= size
        return this.decoder.write(buffer.subarray(0, read))
    }

    private size (): number | null {
        try {
            return statSync(this.file).size
        } catch {
            return null
        }
    }

    /** Moves the offset forward to just after the next newline, dropping the line cut in two */
    private skipToLineStart (): void {
        const length = Math.min(this.offset, 64 * 1024)
        const buffer = Buffer.alloc(length)
        const fd = openSync(this.file, 'r')
        try {
            readSync(fd, buffer, 0, length, this.offset)
            const newline = buffer.indexOf(10)
            this.offset = newline === -1 ? this.offset + length : this.offset + newline + 1
        } catch {
            // unreadable right now: the next read() will notice
        } finally {
            closeSync(fd)
        }
    }
}
