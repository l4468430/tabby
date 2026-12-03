import { OutputRingBuffer } from './outputRingBuffer'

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
    quietMs?: number
    maxChars?: number
}

export interface RunCommandResult {
    status: RunCommandStatus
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
const MAX_TIMEOUT_MS = 120_000

/**
 * Sends a command to a terminal session, waits for its output to settle (or timeout / disconnect /
 * abort), and returns only the incremental output produced after sending.
 */
export function startRunCommand (host: CommandRunnerHost, options: RunCommandOptions): RunnerHandle<RunCommandResult> {
    const startTime = host.now()
    if (!host.isOpen()) {
        return {
            promise: Promise.resolve({
                status: 'disconnected',
                output: '',
                nextSeq: host.ring.latestSeq,
                truncated: false,
                elapsedMs: 0,
            }),
            abort: () => undefined,
        }
    }
    if (host.isAlternateScreen()) {
        return {
            promise: Promise.resolve({
                status: 'alt_screen',
                output: '',
                nextSeq: host.ring.latestSeq,
                truncated: false,
                elapsedMs: 0,
            }),
            abort: () => undefined,
        }
    }

    const timeoutMs = Math.max(500, Math.min(MAX_TIMEOUT_MS, Math.round(options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS)))
    const quietMs = Math.max(MIN_QUIET_MS, Math.min(10_000, Math.round(options.quietMs ?? DEFAULT_QUIET_MS)))
    const maxChars = Math.max(512, Math.round(options.maxChars ?? 16384))
    const startSeq = host.ring.latestSeq
    const initialPartial = host.ring.currentPartial
    const beforeSendOutputAt = host.lastOutputAt()

    let timer: unknown = null
    let settled = false
    let finishFn: ((status: RunCommandStatus) => void) = () => undefined

    const promise = new Promise<RunCommandResult>(resolve => {
        const finish = (status: RunCommandStatus) => {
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
                output: read.text,
                nextSeq: read.nextSeq,
                truncated: read.truncated,
                elapsedMs: Math.max(0, host.now() - startTime),
            })
        }
        finishFn = finish

        const payload = options.addNewLine === false ? options.command : `${options.command}\r`
        host.send(payload)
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
            const sawOutput = lastOut > beforeSendOutputAt
                || host.ring.latestSeq > startSeq
                || host.ring.currentPartial !== initialPartial

            if (sawOutput && now - lastOut >= quietMs) {
                finish('settled')
                return
            }
            if (!sawOutput && elapsed >= Math.max(quietMs * 2, 1000)) {
                finish('settled')
                return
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
