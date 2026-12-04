import { OutputLine, OutputRingBuffer } from './outputRingBuffer'

export type RunCommandStatus = 'settled' | 'timeout' | 'alt_screen' | 'disconnected' | 'aborted'
export type WaitForStatus = 'matched' | 'timeout' | 'disconnected' | 'aborted'

export interface CommandRunnerHost {
    isOpen: () => boolean
    isAlternateScreen: () => boolean
    lastOutputAt: () => number
    ring: OutputRingBuffer
    send: (payload: string) => void
    now: () => number
    setTimer: (cb: () => void, ms: number) => unknown
    clearTimer: (handle: unknown) => void
}

export interface RunCommandOptions {
    command: string
    addNewLine?: boolean
    timeoutMs?: number
    /** How still the output must have become after the last of it, where the prompt cannot be made out */
    quietMs?: number
    /**
     * How long to wait for the command's output to begin. The prompt being known, it is also how
     * long a pause in the output is given before what there is has to do: a command may wait a
     * while before it prints anything, and output that merely came to rest says it is still running.
     */
    firstOutputMs?: number
    maxChars?: number
}

export interface RunCommandResult {
    status: RunCommandStatus
    /** Once the command settled, what told it was over: the prompt coming back, the output coming to rest, or no output at all */
    settledBy?: 'prompt' | 'quiet' | 'none'
    output: string
    nextSeq: number
    truncated: boolean
    elapsedMs: number
}

export interface WaitForOptions {
    pattern: string
    isRegex?: boolean
    caseSensitive?: boolean
    timeoutMs?: number
    maxChars?: number
}

export interface WaitForResult {
    status: WaitForStatus
    match?: string
    output: string
    nextSeq: number
    elapsedMs: number
}

export interface RunnerHandle<T> {
    promise: Promise<T>
    abort: () => void
}

const POLL_MS = 50
const DEFAULT_RUN_TIMEOUT_MS = 30_000
const DEFAULT_QUIET_MS = 600
const MIN_QUIET_MS = 150
const DEFAULT_FIRST_OUTPUT_MS = 5000
const MAX_TIMEOUT_MS = 120_000
/** How still the output must be once the prompt is back before the command counts as over */
const PROMPT_QUIET_MS = 150

/**
 * Sends a command to a terminal session and waits for it to be over (or for a timeout, a
 * disconnect or an abort), and returns only the output that came after it.
 *
 * How the end is told depends on whether the prompt can be made out. A terminal that echoes what is
 * typed prints the command at the end of the prompt line, so the first line to come holds the
 * prompt and the command; what stands before the command there is the prompt, and once it is back
 * on a line of its own the command is over, however long it ran and whether it printed anything.
 * Output that gets in ahead of the echo takes the prompt with it, and then the prompt is not
 * known, as it is not on a device that echoes nothing: there, output that has come to rest for
 * `quietMs` is taken as the end.
 */
export function startRunCommand (host: CommandRunnerHost, options: RunCommandOptions): RunnerHandle<RunCommandResult> {
    const startTime = host.now()
    const notRun = (status: RunCommandStatus): RunCommandResult => ({
        status,
        output: '',
        nextSeq: host.ring.latestSeq,
        truncated: false,
        elapsedMs: 0,
    })
    if (!host.isOpen()) {
        return { promise: Promise.resolve(notRun('disconnected')), abort: () => undefined }
    }
    if (host.isAlternateScreen()) {
        return { promise: Promise.resolve(notRun('alt_screen')), abort: () => undefined }
    }

    const timeoutMs = Math.max(500, Math.min(MAX_TIMEOUT_MS, Math.round(options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS)))
    const quietMs = Math.max(MIN_QUIET_MS, Math.min(10_000, Math.round(options.quietMs ?? DEFAULT_QUIET_MS)))
    const firstOutputMs = Math.max(500, Math.min(timeoutMs, Math.round(options.firstOutputMs ?? DEFAULT_FIRST_OUTPUT_MS)))
    const maxChars = Math.max(512, Math.round(options.maxChars ?? 16384))
    const startSeq = host.ring.latestSeq
    // what a terminal that echoes prints for the command, when the command is one line
    const typed = options.command.trimEnd()
    const echoed = typed && !/[\r\n]/.test(typed) ? typed : ''

    /** The line the command was echoed on, once it has come */
    let echo: OutputLine | null = null
    /** What stands before the command on its echo line, as it stands, spaces at the end included; null until it is known, and when nothing does */
    let prompt: string | null = null

    let timer: unknown = null
    let settled = false
    let finishFn: ((status: RunCommandStatus, settledBy?: RunCommandResult['settledBy']) => void) = () => undefined

    const promise = new Promise<RunCommandResult>(resolve => {
        const finish = (status: RunCommandStatus, settledBy?: RunCommandResult['settledBy']) => {
            if (settled) {
                return
            }
            settled = true
            if (timer !== null) {
                host.clearTimer(timer)
                timer = null
            }
            const read = host.ring.readAfter(startSeq, 500, maxChars)
            let text = read.text
            if (settledBy === 'prompt' && prompt !== null && text.endsWith(prompt)) {
                // the prompt the command ended at is where the next one starts, not part of what this one printed
                text = text.slice(0, text.length - prompt.length).replace(/\n$/, '')
            }
            resolve({
                status,
                settledBy,
                output: text,
                nextSeq: read.nextSeq,
                truncated: read.truncated,
                elapsedMs: Math.max(0, host.now() - startTime),
            })
        }
        finishFn = finish

        host.send(options.addNewLine === false ? options.command : `${options.command}\r`)
        const sentAt = host.now()

        const tick = () => {
            timer = null
            if (settled) {
                return
            }
            if (!host.isOpen()) {
                finish('disconnected')
                return
            }
            const now = host.now()
            const elapsed = now - sentAt
            const lastOut = host.lastOutputAt()
            const sawOutput = host.ring.latestSeq > startSeq

            if (!echo && echoed) {
                // Only the first line after the command can be its echo. Looking further for it
                // would take a line of output that happens to hold the command for the echo.
                const line = host.ring.lineAfter(startSeq)
                if (line) {
                    const shown = line.text.trimEnd()
                    // The command may not end the line: a shell that offers the rest of an earlier
                    // command as it is typed puts that after the cursor, on the same line
                    const at = shown.indexOf(echoed)
                    if (at >= 0) {
                        echo = line
                        prompt = shown.slice(0, at) || null
                    }
                }
            }

            if (prompt !== null) {
                // The prompt is known: the command is over once the prompt is back on a line of its
                // own, which tells a command still running from one that has finished.
                const back = echo !== null && host.ring.unfinishedLineSeq > echo.seq && host.ring.currentPartial.startsWith(prompt)
                if (back && now - lastOut >= PROMPT_QUIET_MS) {
                    finish('settled', 'prompt')
                    return
                }
                // a program that took the terminal over never gives the prompt back: once nothing has
                // come for a while, what there is has to do
                if (sawOutput && now - lastOut >= firstOutputMs) {
                    finish('settled', 'quiet')
                    return
                }
            } else {
                if (sawOutput && now - lastOut >= quietMs) {
                    finish('settled', 'quiet')
                    return
                }
                if (!sawOutput && elapsed >= firstOutputMs) {
                    finish('settled', 'none')
                    return
                }
            }
            if (elapsed >= timeoutMs) {
                finish('timeout')
                return
            }
            timer = host.setTimer(tick, POLL_MS)
        }

        timer = host.setTimer(tick, POLL_MS)
    })

    return {
        promise,
        abort: () => finishFn('aborted'),
    }
}

/** Waits until new output after start matches a substring or regex (or times out / disconnects / aborts) */
export function startWaitFor (host: CommandRunnerHost, options: WaitForOptions): RunnerHandle<WaitForResult> {
    const startTime = host.now()
    const startSeq = host.ring.latestSeq
    if (!host.isOpen()) {
        return {
            promise: Promise.resolve({
                status: 'disconnected',
                output: '',
                nextSeq: startSeq,
                elapsedMs: 0,
            }),
            abort: () => undefined,
        }
    }
    const timeoutMs = Math.max(500, Math.min(MAX_TIMEOUT_MS, Math.round(options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS)))
    const maxChars = Math.max(512, Math.round(options.maxChars ?? 16384))
    const caseSensitive = !!options.caseSensitive
    let regex: RegExp | null = null
    if (options.isRegex) {
        regex = new RegExp(options.pattern, caseSensitive ? 'u' : 'iu')
    }
    const needle = caseSensitive ? options.pattern : options.pattern.toLowerCase()

    let timer: unknown = null
    let settled = false
    let finishFn: ((status: WaitForStatus, match?: string) => void) = () => undefined

    const checkMatch = (text: string): string | null => {
        if (!options.pattern) {
            return null
        }
        if (regex) {
            const m = regex.exec(text)
            return m ? m[0] : null
        }
        const hay = caseSensitive ? text : text.toLowerCase()
        const idx = hay.indexOf(needle)
        return idx === -1 ? null : text.slice(idx, idx + options.pattern.length)
    }

    const promise = new Promise<WaitForResult>(resolve => {
        const finish = (status: WaitForStatus, match?: string) => {
            if (settled) {
                return
            }
            settled = true
            if (timer !== null) {
                host.clearTimer(timer)
                timer = null
            }
            const read = host.ring.readAfter(startSeq, 500, maxChars)
            resolve({
                status,
                match,
                output: read.text,
                nextSeq: read.nextSeq,
                elapsedMs: Math.max(0, host.now() - startTime),
            })
        }
        finishFn = finish

        const tick = () => {
            timer = null
            if (settled) {
                return
            }
            const read = host.ring.readAfter(startSeq, 500, maxChars)
            const matched = checkMatch(read.text)
            if (matched !== null) {
                finish('matched', matched)
                return
            }
            if (!host.isOpen()) {
                finish('disconnected')
                return
            }
            if (host.now() - startTime >= timeoutMs) {
                finish('timeout')
                return
            }
            timer = host.setTimer(tick, POLL_MS)
        }

        timer = host.setTimer(tick, POLL_MS)
    })

    return {
        promise,
        abort: () => finishFn('aborted'),
    }
}
