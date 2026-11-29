import { closeSync, mkdirSync, openSync, statSync, writeSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AnsiStripper } from './ansiStripper'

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
    /** Called once when writing fails; the logger closes itself afterwards */
    onError?: (error: Error) => void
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

    constructor (public readonly options: OutputLoggerOptions) {
        this.eol = options.eol ?? os.EOL
        this.maxLineLength = options.maxLineLength ?? 16 * 1024
        this.outputLines = new LineAssembler(this.maxLineLength, line => this.writeLine(line))
        this.inputLines = new LineAssembler(this.maxLineLength, line => {
            if (line) {
                this.writeLine(`[INPUT] ${line}`)
            }
        })
    }

    get filePath (): string {
        return this.options.filePath
    }

    /** Whether the log file is open */
    get active (): boolean {
        return this.fd !== null
    }

    /** The error that stopped the logger, if any */
    get error (): Error | null {
        return this.failure
    }

    /** Creates the log file (and its directories) and starts writing */
    open (): void {
        if (this.fd !== null) {
            return
        }
        try {
            ensureDirectory(path.dirname(this.options.filePath))
            let existed = false
            try {
                existed = statSync(this.options.filePath).size > 0
            } catch {
                existed = false
            }
            this.fd = openSync(this.options.filePath, this.options.onExistingFile === 'overwrite' ? 'w' : 'a')
            if (existed && this.options.onExistingFile === 'append') {
                // keep sessions appended to the same file apart
                const description = this.options.sessionDescription ? ` (${this.options.sessionDescription})` : ''
                this.writeLine(`----- Session started${description} -----`)
            }
        } catch (error) {
            this.fail(error as Error)
        }
    }

    /** Terminal output */
    writeOutput (data: Buffer): void {
        if (this.fd === null) {
            return
        }
        this.outputLines.push(this.outputStripper.push(data))
    }

    /** What the user typed into the terminal */
    writeInput (data: Buffer): void {
        if (this.fd === null) {
            return
        }
        this.inputLines.push(this.inputStripper.push(data))
    }

    /** Writes out unfinished lines and closes the file */
    close (): void {
        if (this.fd === null) {
            return
        }
        this.outputLines.push(this.outputStripper.flush())
        this.inputLines.push(this.inputStripper.flush())
        this.outputLines.flush()
        if (this.wroteSinceOpen) {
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
        const prefix = this.options.linePrefix?.() ?? ''
        const text = `${prefix ? prefix + ' ' : ''}${line}${this.eol}`
        try {
            const buffer = Buffer.from(text, 'utf8')
            let offset = 0
            while (offset < buffer.length) {
                offset += writeSync(this.fd, buffer, offset, buffer.length - offset)
            }
            this.wroteSinceOpen = true
        } catch (error) {
            this.fail(error as Error)
        }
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
