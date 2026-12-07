import { DEFAULT_QUICK_LINE_DELAY_MS, quickCommandDelays, quickCommandPayloads } from '../quick/quickSend'

/** Shortest allowed interval between repeat rounds, to guard against accidental tight-loop flooding */
export const MIN_REPEAT_INTERVAL_MS = 500
/** Default time session output must stay quiet before the next round is sent */
export const DEFAULT_REPEAT_QUIET_MS = 500
/** Minimum re-check delay when waiting for an alternate-screen app (vim/top/less) to exit */
const ALT_SCREEN_RECHECK_MS = 500

export type RepeatWaitReason = 'none' | 'output' | 'alternate-screen'
export type RepeatStopReason = 'manual' | 'completed' | 'disconnected' | 'empty'

export interface RepeatSendConfig {
    text: string
    label: string
    /** Milliseconds between the end of one round and the start of the next */
    intervalMs: number
    /** Stop after this many rounds; 0 means repeat until stopped */
    maxRuns: number
    /** Send the first round immediately on start instead of waiting one interval */
    sendImmediately: boolean
    /** Wait until session output has been quiet for `quietMs` before sending the next round */
    waitForQuiet: boolean
    /** Milliseconds of silence required when `waitForQuiet` is true */
    quietMs: number
    addNewLine: boolean
    lineByLine: boolean
    lineDelayMs: number
    /** The pauses between the lines as they were recorded, waited rather than `lineDelayMs` when they are one fewer than the lines */
    linePauses?: number[]
}

export interface RepeatSendState {
    running: boolean
    label: string
    text: string
    intervalMs: number
    maxRuns: number
    sentCount: number
    waiting: RepeatWaitReason
    stopReason: RepeatStopReason | null
}

export interface RepeatSenderHost {
    isOpen: () => boolean
    isAlternateScreen: () => boolean
    lastOutputAt: () => number
    send: (payload: string) => void
    now: () => number
    setTimer: (callback: () => void, delayMs: number) => unknown
    clearTimer: (handle: unknown) => void
    onStateChange: (state: RepeatSendState) => void
}

/**
 * Repeats sending a command (single-line or multi-line) to one terminal session on a schedule.
 * Rounds never overlap, wait for output to settle when asked, stay out of alternate-screen apps,
 * and stop cleanly when the session disconnects or `maxRuns` is reached.
 */
export class RepeatSender {
    private readonly config: RepeatSendConfig
    private readonly payloads: string[]
    private readonly stepDelays: number[]
    private timer: unknown = null
    private running = false
    private sentCount = 0
    private waiting: RepeatWaitReason = 'none'
    private stopReason: RepeatStopReason | null = null

    constructor (config: RepeatSendConfig, private host: RepeatSenderHost) {
        const intervalMs = Number.isFinite(config.intervalMs)
            ? Math.max(MIN_REPEAT_INTERVAL_MS, Math.round(config.intervalMs))
            : MIN_REPEAT_INTERVAL_MS
        const maxRuns = Number.isFinite(config.maxRuns) && config.maxRuns > 0 ? Math.floor(config.maxRuns) : 0
        const quietMs = Number.isFinite(config.quietMs) && config.quietMs >= 0 ? Math.round(config.quietMs) : DEFAULT_REPEAT_QUIET_MS
        const lineDelayMs = Number.isFinite(config.lineDelayMs) && config.lineDelayMs >= 0
            ? Math.round(config.lineDelayMs)
            : DEFAULT_QUICK_LINE_DELAY_MS
        this.config = { ...config, intervalMs, maxRuns, quietMs, lineDelayMs }
        this.payloads = quickCommandPayloads(this.config.text, this.config.addNewLine, this.config.lineByLine)
        const cumulative = quickCommandDelays(this.payloads, this.config.lineByLine, this.config.lineDelayMs, this.config.linePauses)
        this.stepDelays = cumulative.map((ms, index) => (index === 0 ? 0 : Math.max(0, ms - cumulative[index - 1])))
    }

    get state (): RepeatSendState {
        return {
            running: this.running,
            label: this.config.label,
            text: this.config.text,
            intervalMs: this.config.intervalMs,
            maxRuns: this.config.maxRuns,
            sentCount: this.sentCount,
            waiting: this.waiting,
            stopReason: this.stopReason,
        }
    }

    start (): void {
        if (this.running) {
            return
        }
        if (!this.payloads.length) {
            this.finish('empty')
            return
        }
        if (!this.host.isOpen()) {
            this.finish('disconnected')
            return
        }
        this.running = true
        this.sentCount = 0
        this.waiting = 'none'
        this.stopReason = null
        this.notify()
        if (this.config.sendImmediately) {
            this.attemptRound()
        } else {
            this.schedule(() => this.attemptRound(), this.config.intervalMs)
        }
    }

    stop (reason: RepeatStopReason = 'manual'): void {
        if (!this.running) {
            return
        }
        this.finish(reason)
    }

    private attemptRound (): void {
        if (!this.running) {
            return
        }
        if (!this.host.isOpen()) {
            this.finish('disconnected')
            return
        }
        if (this.host.isAlternateScreen()) {
            this.setWaiting('alternate-screen')
            this.schedule(() => this.attemptRound(), Math.max(ALT_SCREEN_RECHECK_MS, this.config.quietMs))
            return
        }
        if (this.config.waitForQuiet && this.config.quietMs > 0) {
            const since = this.host.now() - this.host.lastOutputAt()
            if (since >= 0 && since < this.config.quietMs) {
                this.setWaiting('output')
                this.schedule(() => this.attemptRound(), Math.max(50, this.config.quietMs - since))
                return
            }
        }
        this.setWaiting('none')
        this.sendStep(0)
    }

    private sendStep (index: number): void {
        if (!this.running) {
            return
        }
        if (!this.host.isOpen()) {
            this.finish('disconnected')
            return
        }
        this.host.send(this.payloads[index])
        if (index + 1 >= this.payloads.length) {
            this.finishRound()
            return
        }
        const nextDelay = this.stepDelays[index + 1]
        if (nextDelay > 0) {
            this.schedule(() => this.sendStep(index + 1), nextDelay)
        } else {
            this.sendStep(index + 1)
        }
    }

    private finishRound (): void {
        if (!this.running) {
            return
        }
        this.sentCount++
        if (this.config.maxRuns > 0 && this.sentCount >= this.config.maxRuns) {
            this.finish('completed')
            return
        }
        this.notify()
        this.schedule(() => this.attemptRound(), this.config.intervalMs)
    }

    private setWaiting (waiting: RepeatWaitReason): void {
        if (this.waiting !== waiting) {
            this.waiting = waiting
            this.notify()
        }
    }

    private schedule (callback: () => void, delayMs: number): void {
        this.clearScheduled()
        this.timer = this.host.setTimer(() => {
            this.timer = null
            callback()
        }, delayMs)
    }

    private clearScheduled (): void {
        if (this.timer !== null) {
            this.host.clearTimer(this.timer)
            this.timer = null
        }
    }

    private finish (reason: RepeatStopReason): void {
        this.clearScheduled()
        this.running = false
        this.waiting = 'none'
        this.stopReason = reason
        this.notify()
    }

    private notify (): void {
        this.host.onStateChange(this.state)
    }
}
