import { closeSync, mkdirSync, openSync, statSync, writeSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AnsiStripper } from './ansiStripper'
import { formatTimestamp } from './timestamp'

/**
 * Creates a directory and its missing parents, one level at a time.
 *
 * `mkdirSync(..., { recursive: true })` loops forever on some paths (e.g. under `/proc`), and this
 * runs on the UI thread, so the recursion is done by hand and stops at the first error.
 */
export function ensureDirectory (directory: string): void {
    const missing: string[] = []
    let current = directory
    for (;;) {
        try {
            if (!statSync(current).isDirectory()) {
                throw new Error(`${current} is not a directory`)
            }
            break
        } catch (error) {
            if ((error as { code?: string }).code !== 'ENOENT') {
                throw error
            }
            const parent = path.dirname(current)
            if (parent === current) {
                throw error
            }
            missing.unshift(current)
            current = parent
        }
    }
    for (const dir of missing) {
        try {
            mkdirSync(dir)
        } catch (error) {
            if ((error as { code?: string }).code !== 'EEXIST') {
                throw error
            }
        }
    }
}

/** The day of a date as `YYYY-MM-DD`, for telling days apart */
function dayOf (date: Date): string {
    return formatTimestamp('YYYY-MM-DD', date)
}

export interface OutputLoggerOptions {
    filePath: string
    onExistingFile: 'append' | 'overwrite'
    /** Text put at the start of every line, e.g. a timestamp */
    linePrefix?: () => string
    /** Describes the session in the "Session started" marker, e.g. `ssh root@10.0.0.1:22` */
    sessionDescription?: string
    eol?: string
    /** Lines longer than this are written out as they are */
    maxLineLength?: number
    /** Splits the log into several files; checked between lines, so a line is never cut in two */
    rotation?: OutputLoggerRotation
    /**
     * Path of the file a roll moves on to; gets the current path, the number of the roll (1 for the
     * first) and the current time. Leaving it out, or returning the current path, turns rotation off.
     */
    nextFilePath?: (current: string, roll: number, now: Date) => string
    /** Called after the log moved on to the next file */
    onRolled?: (previous: string, next: string) => void
    /** The current time; only tests need to replace it */
    now?: () => Date
    /** Called once when writing fails; the logger closes itself afterwards */
    onError?: (error: Error) => void
}

export interface OutputLoggerRotation {
    type: 'daily' | 'size'
    /** For `size`: a new file starts once this many bytes have been written */
    maxBytes?: number
}

/** Turns a character stream into finished lines: `\n` and lone `\r` end a line, backspace erases */
export class LineAssembler {
    private line = ''
    private lastWasCR = false

    constructor (private maxLineLength: number, private onLine: (line: string) => void) { }

    push (text: string): void {
        for (const char of text) {
            if (char === '\n' || char === '\r') {
                if (char === '\n' && this.lastWasCR) {
                    this.lastWasCR = false
                    continue
                }
                this.lastWasCR = true
                this.flushLine()
                continue
            }
            this.lastWasCR = false
            if (char === '\b') {
                this.line = this.line.slice(0, -1)
                continue
            }
            if (char === '\t' || (char >= ' ' && char !== '\x7f')) {
                this.line += char
            }
            if (this.line.length > this.maxLineLength) {
                this.flushLine()
            }
        }
    }

    /** Writes out a line that has not been terminated yet */
    flush (): void {
        this.lastWasCR = false
        if (this.line) {
            this.flushLine()
        }
    }

    private flushLine (): void {
        const line = this.line
        this.line = ''
        this.onLine(line)
    }
}

/**
 * Writes a terminal session to a log file as plain text, one line per line of output.
 * Escape sequences are removed; output is written synchronously so the order is kept.
 */
export class OutputLogger {
    private fd: number | null = null
    private outputStripper = new AnsiStripper()
    private inputStripper = new AnsiStripper()
    private outputLines: LineAssembler
    private inputLines: LineAssembler
    private failure: Error | null = null
    private wroteSinceOpen = false
    private readonly eol: string
    private readonly maxLineLength: number
    private rotation: OutputLoggerRotation | undefined
    private readonly nextFilePath: ((current: string, roll: number, now: Date) => string) | undefined
    private readonly now: () => Date
    private currentPath: string
    private rolls = 0
    /** Bytes in the current file, counting what was there before it was opened for appending */
    private bytesWritten = 0
    /** The day the current file belongs to, as `YYYY-MM-DD` */
    private currentDay = ''
    /** The file was just rotated and no line has been written to the new one yet */
    private justRolled = false
    /** Output and input are left out of the log until resume() */
    private isPaused = false

    constructor (public readonly options: OutputLoggerOptions) {
        this.eol = options.eol ?? os.EOL
        this.maxLineLength = options.maxLineLength ?? 16 * 1024
        this.rotation = options.rotation
        this.nextFilePath = options.nextFilePath
        this.now = options.now ?? (() => new Date())
        this.currentPath = options.filePath
        this.outputLines = new LineAssembler(this.maxLineLength, line => this.writeLine(line))
        this.inputLines = new LineAssembler(this.maxLineLength, line => {
            if (line) {
                this.writeLine(`[INPUT] ${line}`)
            }
        })
    }

    /** The file being written to right now; changes when the log is rotated */
    get filePath (): string {
        return this.currentPath
    }

    /** How many times the log moved on to a new file */
    get rollCount (): number {
        return this.rolls
    }

    /** Whether the log file is open */
    get active (): boolean {
        return this.fd !== null
    }

    /** The error that stopped the logger, if any */
    get error (): Error | null {
        return this.failure
    }

    /** Whether output and input are being left out, after pause() and until resume() */
    get paused (): boolean {
        return this.isPaused
    }

    /** Creates the log file (and its directories) and starts writing */
    open (): void {
        if (this.fd !== null) {
            return
        }
        try {
            ensureDirectory(path.dirname(this.options.filePath))
            let existingSize = 0
            try {
                existingSize = statSync(this.options.filePath).size
            } catch {
                existingSize = 0
            }
            this.fd = openSync(this.options.filePath, this.options.onExistingFile === 'overwrite' ? 'w' : 'a')
            this.bytesWritten = this.options.onExistingFile === 'overwrite' ? 0 : existingSize
            this.currentDay = dayOf(this.now())
            // every file says which session it belongs to, and sessions appended to one file stay apart
            const description = this.options.sessionDescription ? ` (${this.options.sessionDescription})` : ''
            this.writeLine(`----- Session started${description} -----`)
        } catch (error) {
            this.fail(error as Error)
        }
    }

    /**
     * Leaves output and input out of the log until resume(), each marked in the file. The line
     * being written is finished first, so that its rest, which comes after the pause, is not
     * attached to it.
     */
    pause (): void {
        if (this.isPaused || this.fd === null) {
            return
        }
        this.isPaused = true
        this.outputLines.flush()
        this.inputLines.flush()
        this.writeLine('----- Recording paused -----')
    }

    /** Ends a pause started with pause() */
    resume (): void {
        if (!this.isPaused) {
            return
        }
        this.isPaused = false
        this.writeLine('----- Recording resumed -----')
    }

    /** Terminal output */
    writeOutput (data: Buffer): void {
        if (this.fd === null) {
            return
        }
        const text = this.outputStripper.push(data)
        // the stripper is fed during a pause too, so that an escape sequence split by the pause is still removed whole
        if (!this.isPaused) {
            this.outputLines.push(text)
        }
    }

    /** What the user typed into the terminal */
    writeInput (data: Buffer): void {
        if (this.fd === null) {
            return
        }
        const text = this.inputStripper.push(data)
        if (!this.isPaused) {
            this.inputLines.push(text)
        }
    }

    /** Writes out unfinished lines and closes the file */
    close (): void {
        this.isPaused = false
        if (this.fd === null) {
            return
        }
        this.outputLines.push(this.outputStripper.flush())
        this.inputLines.push(this.inputStripper.flush())
        this.outputLines.flush()
        if (this.wroteSinceOpen) {
            // the closing note stays in the file the session ended in
            this.rotation = undefined
            this.writeLine('----- Session ended -----')
        }
        const fd = this.fd
        this.fd = null
        try {
            closeSync(fd)
        } catch {
            // already closed
        }
    }

    private writeLine (line: string): void {
        if (this.fd === null) {
            return
        }
        if (this.shouldRoll()) {
            // writeText looks at the file handle again, so a failed roll loses this line only
            this.roll()
        }
        const prefix = this.options.linePrefix?.() ?? ''
        this.writeText(`${prefix ? prefix + ' ' : ''}${line}${this.eol}`)
        this.justRolled = false
    }

    /** Writes without looking at the rotation rules, e.g. the notes that accompany a roll */
    private writeText (text: string): void {
        if (this.fd === null) {
            return
        }
        try {
            const buffer = Buffer.from(text, 'utf8')
            let offset = 0
            while (offset < buffer.length) {
                offset += writeSync(this.fd, buffer, offset, buffer.length - offset)
            }
            this.bytesWritten += buffer.length
            this.wroteSinceOpen = true
        } catch (error) {
            this.fail(error as Error)
        }
    }

    private shouldRoll (): boolean {
        if (!this.rotation || !this.nextFilePath || this.justRolled) {
            return false
        }
        if (this.rotation.type === 'daily') {
            return dayOf(this.now()) !== this.currentDay
        }
        return this.bytesWritten >= (this.rotation.maxBytes ?? 0)
    }

    /** Closes the current file and continues in the next one, with a note in both saying where */
    private roll (): void {
        const next = this.nextFilePath!(this.currentPath, this.rolls + 1, this.now())
        if (!next || next === this.currentPath) {
            // nowhere to roll to: stay in this file instead of failing
            this.rotation = undefined
            return
        }
        const previous = this.currentPath
        this.writeText(`----- Continued in ${path.basename(next)} -----${this.eol}`)

        const fd = this.fd
        this.fd = null
        try {
            if (fd !== null) {
                closeSync(fd)
            }
        } catch {
            // already closed
        }
        try {
            let existingSize = 0
            try {
                existingSize = statSync(next).size
            } catch {
                existingSize = 0
            }
            this.fd = openSync(next, 'a')
            this.bytesWritten = existingSize
        } catch (error) {
            this.fail(error as Error)
            return
        }
        this.currentPath = next
        this.currentDay = dayOf(this.now())
        this.rolls++
        // the notes alone can exceed a small limit: the next line goes into the new file first
        this.justRolled = true
        this.writeText(`----- Continued from ${path.basename(previous)} -----${this.eol}`)
        this.options.onRolled?.(previous, next)
    }

    private fail (error: Error): void {
        if (this.fd !== null) {
            try {
                closeSync(this.fd)
            } catch {
                // ignore
            }
        }
        this.fd = null
        this.failure = error
        this.options.onError?.(error)
    }
}

