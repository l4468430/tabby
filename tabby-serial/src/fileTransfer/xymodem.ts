/**
 * Sending a file over a serial line with XMODEM or YMODEM, the way U-Boot takes it: `loadx` for the
 * first, `loady` for the second. The sender speaks the protocol; the file, the port, the clock and
 * the timers are given to it, so that it can be tried with none of them real.
 *
 * XMODEM: the device asks for the file with NAK, for blocks checked by a checksum, or with 'C', for
 * blocks checked by a CRC. Then come blocks of 128 bytes, numbered from 1, each acknowledged before
 * the next. EOT ends the file.
 *
 * YMODEM: the device asks with 'C'. Block 0 comes first, saying the name and the size of the file;
 * the device acknowledges it and asks again. Then come blocks of 1024 bytes, and EOT. The device
 * answers the first EOT with NAK to have it said again, acknowledges the second, and asks whether
 * another file follows: a block 0 naming no file says none does.
 */

/** How a file goes: by XMODEM, on its own; or by YMODEM, which tells its name and size first */
export type XyModemProtocol = 'xmodem' | 'ymodem'

/** What the sender needs of the file and of the port */
export interface XyModemTransport {
    /** The file's name, as the device is told it (YMODEM) */
    name: string
    /** The file's size in bytes */
    size: number
    /** Up to `length` bytes of the file from `offset`; fewer only at its end */
    read: (offset: number, length: number) => Promise<Buffer>
    /** Puts bytes on the port */
    write: (data: Buffer) => void
}

/** Where a transfer stands, for whoever shows it */
export interface XyModemProgress {
    /** `waiting` for the device to ask for the file; `sending`, acknowledged block by block; `done` */
    phase: 'waiting' | 'sending' | 'done'
    /** Bytes of the file the device has acknowledged */
    sent: number
    total: number
}

/** How a transfer ended */
export type XyModemEnd =
    | { outcome: 'sent', durationMs: number }
    | { outcome: 'cancelled' }
    /** The device said CAN twice */
    | { outcome: 'refused' }
    /** The device did not acknowledge a block, however often it was sent again */
    | { outcome: 'unanswered', block: number }
    /** No device asked for the file in the time given */
    | { outcome: 'not started', waitedMs: number }
    /** The file could not be read */
    | { outcome: 'failed', error: Error }

export interface XyModemOptions {
    /** The time in milliseconds; the clock of the system unless given */
    now?: () => number
    setTimer?: (callback: () => void, ms: number) => unknown
    clearTimer?: (handle: unknown) => void
    /** How long the device is waited for to ask for the file */
    waitForDeviceMs?: number
    /** How long the device is waited for to acknowledge a block before it is sent again */
    answerTimeoutMs?: number
    /** How many times a block is sent before the device is held not to answer */
    tries?: number
    /**
     * A 'C' on its own is the device asking; a 'C' a word goes on from is a letter in something
     * the device says. It is given this long to tell, when nothing follows at once.
     */
    pollSettleMs?: number
    onProgress?: (progress: XyModemProgress) => void
}

const SOH = 0x01
const STX = 0x02
const EOT = 0x04
const ACK = 0x06
const NAK = 0x15
const CAN = 0x18
const C = 0x43
const CR = 0x0d
const LF = 0x0a
/** What a block is padded with to its full length */
const PAD = 0x1a

/** A short block, of 128 bytes of data */
export const SHORT_BLOCK = 128
/** A long block, of 1024 bytes of data */
export const LONG_BLOCK = 1024

export const DEFAULT_WAIT_FOR_DEVICE_MS = 5 * 60 * 1000
export const DEFAULT_ANSWER_TIMEOUT_MS = 10 * 1000
export const DEFAULT_TRIES = 10
const POLL_SETTLE_MS = 60

/** The CRC of XMODEM and YMODEM: CRC-16 with the polynomial 0x1021, started at 0, not reflected */
export function crc16 (data: Uint8Array): number {
    let crc = 0
    for (const byte of data) {
        crc ^= byte << 8
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
        }
    }
    return crc
}

/** The sum of the bytes, as one byte */
export function checksum (data: Uint8Array): number {
    let sum = 0
    for (const byte of data) {
        sum += byte
    }
    return sum & 0xff
}

/**
 * One block as it goes on the line: its type, its number and the complement of that, its data
 * padded to the block's length, and its check: two bytes of CRC, or one of checksum.
 */
export function frame (type: number, number: number, data: Uint8Array, crc: boolean): Buffer {
    const length = type === SOH ? SHORT_BLOCK : LONG_BLOCK
    const packet = Buffer.alloc(length + (crc ? 5 : 4))
    packet[0] = type
    packet[1] = number & 0xff
    packet[2] = ~number & 0xff
    // no more than the block holds: what is over is left out
    const given = data.subarray(0, length)
    packet.set(given, 3)
    packet.fill(PAD, 3 + given.length, 3 + length)
    const body = packet.subarray(3, 3 + length)
    if (crc) {
        const sum = crc16(body)
        packet[3 + length] = sum >> 8
        packet[4 + length] = sum & 0xff
    } else {
        packet[3 + length] = checksum(body)
    }
    return packet
}

/** The header of YMODEM, block 0: the name, then the size in bytes, then what is not used here, all in 128 bytes */
export function ymodemHeader (name: string, size: number): Buffer {
    const header = Buffer.alloc(SHORT_BLOCK)
    header.write(`${name}\0${size} 0 0 0\0`, 0, 'binary')
    return header
}

/** Whether a byte is a letter or a digit: what goes on from a 'C` that is a letter in a word */
function isWordByte (byte: number): boolean {
    return (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)
}

/** Whether a 'C' after this byte may be the device asking: at the start, after a line end, or after another byte of the protocol */
function asksAfter (previous: number | null): boolean {
    return previous === null || previous === CR || previous === LF || previous === ACK || previous === NAK || previous === CAN || previous === C
}

/** Why a transfer stopped before the file was sent */
class Stopped extends Error {
    private detail: { block?: number, waitedMs?: number }

    constructor (private why: 'cancelled' | 'refused' | 'unanswered' | 'not started', detail: { block?: number, waitedMs?: number } = {}) {
        super(why)
        this.detail = detail
    }

    asEnd (): XyModemEnd {
        switch (this.why) {
            case 'cancelled': return { outcome: 'cancelled' }
            case 'refused': return { outcome: 'refused' }
            case 'unanswered': return { outcome: 'unanswered', block: this.detail.block ?? 0 }
            case 'not started': return { outcome: 'not started', waitedMs: this.detail.waitedMs ?? 0 }
        }
    }
}

/**
 * Sends a file with XMODEM or YMODEM. What the port brings goes through `take` first: the bytes the
 * protocol speaks are taken out of it, and what is left, of what the device says, is given back to
 * go on to the terminal. While the file goes, the keys typed are kept from the port by whoever
 * uses this.
 */
export class XyModemSender {
    /** Answers of the device waiting to be read by the sending */
    private replies: number[] = []
    private waiting: ((reply: number | null) => void)[] = []
    private timers = new Set<unknown>()
    /** The byte before the one at hand, of all the port brought */
    private lastByte: number | null = null
    /** A 'C' that may yet be a letter: held until what follows it tells */
    private held: number[] = []
    private settleTimer: unknown = null
    /** CAN bytes one after the other: two have the device refusing the file */
    private cans = 0
    private cancelled = false
    private refused = false

    constructor (private protocol: XyModemProtocol, private transport: XyModemTransport, private options: XyModemOptions = {}) { }

    /** Ends the transfer where it stands; the sending says so when it comes to it */
    cancel (): void {
        this.cancelled = true
        this.wake(CAN)
    }

    /**
     * Whether the device has asked for the file. Until it has, what is typed on the terminal may go
     * on to the port: the command that has the device ask, `loady`, is typed then. Once the file
     * goes, a key would land among its bytes.
     */
    get asked (): boolean {
        return this.deviceAsked
    }

    /** What the port brought. The bytes the protocol speaks are taken out, and what is left is returned, to go on to the terminal */
    take (data: Uint8Array): Buffer {
        const out: number[] = []
        for (const byte of data) {
            if (this.held.length) {
                // a word goes on from what was held: a letter. Anything else: the device asking
                this.tellHeld(isWordByte(byte), out)
            }
            this.dropSettleTimer()
            const previous = this.lastByte
            this.lastByte = byte
            if (byte === CAN) {
                this.cans++
                this.wake(CAN)
                if (this.cans >= 2) {
                    this.refused = true
                    this.wake(CAN)
                }
            } else if (byte === ACK || byte === NAK) {
                this.cans = 0
                this.wake(byte)
            } else if (byte === C && asksAfter(previous)) {
                this.held.push(C)
            } else {
                out.push(byte)
            }
        }
        if (this.held.length) {
            // nothing followed at once: given a moment, and then it is the device asking
            const held = this.held
            this.settleTimer = this.later(this.options.pollSettleMs ?? POLL_SETTLE_MS, () => {
                this.settleTimer = null
                // unless more came in the meantime, which has told already
                if (this.held === held) {
                    this.tellHeld(false, out)
                }
            })
        }
        return Buffer.from(out)
    }

    /** Of the 'C' bytes held back: letters going on to the terminal when `asText`; else the device asking, told to the sending */
    private tellHeld (asText: boolean, out: number[]): void {
        const held = this.held
        this.held = []
        if (asText) {
            out.push(...held)
        } else {
            held.forEach(() => this.wake(C))
        }
    }

    /** Sends the file, and says how that went */
    async run (): Promise<XyModemEnd> {
        const startedAt = this.now()
        try {
            this.report('waiting', 0)
            await this.waitAsking()
            this.report('sending', 0)
            if (this.protocol === 'ymodem') {
                await this.runYmodem()
            } else {
                await this.runXmodem()
            }
            this.report('done', this.transport.size)
            return { outcome: 'sent', durationMs: this.now() - startedAt }
        } catch (error) {
            if (error instanceof Stopped) {
                return error.asEnd()
            }
            return { outcome: 'failed', error: error instanceof Error ? error : new Error(String(error)) }
        } finally {
            this.dropSettleTimer()
            for (const timer of this.timers) {
                this.options.clearTimer?.(timer)
            }
            this.timers.clear()
        }
    }

    /** Waits for the device to ask for the file: with 'C' for blocks checked by a CRC, or (XMODEM alone) with NAK for a checksum */
    private async waitAsking (): Promise<void> {
        const limit = this.options.waitForDeviceMs ?? DEFAULT_WAIT_FOR_DEVICE_MS
        const beganAt = this.now()
        for (;;) {
            this.checkStopped()
            const left = limit - (this.now() - beganAt)
            if (left <= 0) {
                throw new Stopped('not started', { waitedMs: this.now() - beganAt })
            }
            const reply = await this.nextReply(Math.min(left, 1000))
            this.checkStopped()
            if (reply === C || (reply === NAK && this.protocol === 'xmodem')) {
                this.lastPoll = reply
                this.deviceAsked = true
                return
            }
            // silence, or a CAN: asked on, until the time is up or the device refuses
        }
    }

    private async runXmodem (): Promise<void> {
        const crc = this.lastPoll === NAK ? false : true
        let number = 1
        let offset = 0
        // a file with nothing in it goes as one block, of padding
        do {
            const data = await this.transport.read(offset, SHORT_BLOCK)
            await this.sendBlock(SOH, number, data, crc)
            number = (number + 1) & 0xff
            offset += data.length
            this.report('sending', offset)
        } while (offset < this.transport.size)
        await this.sayEnded()
    }

    private async runYmodem (): Promise<void> {
        // the name and the size go first, in block 0; acknowledged, the device asks for the file itself
        const header = ymodemHeader(this.transport.name, this.transport.size)
        await this.sendBlock(SOH, 0, header, true, true)
        await this.waitAskedAgain(header)
        let number = 1
        let offset = 0
        while (offset < this.transport.size) {
            const data = await this.transport.read(offset, LONG_BLOCK)
            // what is left of the file goes in a short block when it fits one
            await this.sendBlock(data.length <= SHORT_BLOCK ? SOH : STX, number, data, true)
            number = (number + 1) & 0xff
            offset += data.length
            this.report('sending', offset)
        }
        await this.endOfYmodem()
    }

    /**
     * The end of a YMODEM transfer. The device has the whole file by now, the size having gone with
     * its name, so whatever it says from here is gone along with, but silence is not held against
     * it: U-Boot answers the first EOT with NAK to have it said again, acknowledges the second and
     * asks whether another file follows, which a header naming none answers; one that goes by the
     * size may stop listening at the last block instead.
     */
    private async endOfYmodem (): Promise<void> {
        let reply: number | null = null
        for (let tries = 1; ; tries++) {
            this.checkStopped()
            reply = await this.askWith(Buffer.from([EOT]), this.answerTimeoutMs)
            this.checkStopped()
            if (reply !== NAK || tries >= this.tries) {
                break
            }
        }
        // nothing at all: one that goes by the size has had the file and is done with it
        if (reply === null) {
            return
        }
        // acknowledged, and asked whether another file follows: nothing, or anything but the question, ends it
        if (await this.nextReply(this.answerTimeoutMs) !== C) {
            this.checkStopped()
            return
        }
        const none = Buffer.alloc(SHORT_BLOCK)
        for (let tries = 1; ; tries++) {
            this.checkStopped()
            const answer = await this.askWith(frame(SOH, 0, none, true), this.answerTimeoutMs)
            this.checkStopped()
            if (answer !== NAK || tries >= this.tries) {
                return
            }
        }
    }

    /**
     * Sends a block and waits for it to be acknowledged; not acknowledged, it is sent again, so
     * many times and no more. What was said to a copy sent before may still be on its way when
     * the next block goes, and would be taken as said to that: so a block that went more than once
     * has the line waited for a moment first. Not so when `askedAfter`: the device's answer to
     * the block goes on with its question, which must not be dropped.
     */
    private async sendBlock (type: number, number: number, data: Uint8Array, crc: boolean, askedAfter = false): Promise<void> {
        const packet = frame(type, number, data, crc)
        let again = false
        for (let tries = 1; ; tries++) {
            this.checkStopped()
            const reply = await this.askWith(packet, this.answerTimeoutMs)
            this.checkStopped()
            if (reply === ACK) {
                if (again && !askedAfter) {
                    await this.settle()
                    this.checkStopped()
                }
                return
            }
            again = true
            // NAK, the question asked anew, a lone CAN, or silence: once more
            if (tries >= this.tries) {
                throw new Stopped('unanswered', { block: number })
            }
        }
    }

    /** Waits for the device to ask for the data with 'C' once it has the header; a NAK has the header sent again */
    private async waitAskedAgain (header: Buffer): Promise<void> {
        for (let tries = 1; ; tries++) {
            const reply = await this.nextReply(this.answerTimeoutMs)
            this.checkStopped()
            if (reply === C) {
                return
            }
            if (reply === NAK) {
                this.putOnTheLine(frame(SOH, 0, header, true))
            }
            if (tries >= this.tries) {
                throw new Stopped('unanswered', { block: 0 })
            }
        }
    }

    /**
     * Says the file is over with EOT, until the device acknowledges it: XMODEM told no size, so the
     * device needs this to know the file is whole. Some answer the first EOT with NAK, to have it said again.
     */
    private async sayEnded (): Promise<void> {
        for (let tries = 1; ; tries++) {
            this.checkStopped()
            const reply = await this.askWith(Buffer.from([EOT]), this.answerTimeoutMs)
            this.checkStopped()
            if (reply === ACK) {
                return
            }
            if (tries >= this.tries) {
                throw new Stopped('unanswered', { block: -1 })
            }
        }
    }

    /**
     * Puts a block on the line and waits for what the device says to it. What the device said
     * before is dropped first: the device asks again now and then while it waits, and a 'C' from
     * before this block began is not what it says to the block.
     */
    private askWith (data: Buffer, timeoutMs: number): Promise<number | null> {
        this.putOnTheLine(data)
        return this.nextReply(timeoutMs)
    }

    private putOnTheLine (data: Buffer): void {
        // a 'C' not told yet was not said to what goes now, whatever it turns out to be
        this.dropSettleTimer()
        this.held = []
        this.replies.length = 0
        this.transport.write(data)
    }

    /**
     * Lets what was said to a copy of the block sent before come, and drops it. Nothing is
     * outstanding meanwhile, so whatever comes is left over from before.
     */
    private async settle (): Promise<void> {
        const pause: { timer: unknown } = { timer: null }
        await new Promise<void>(resolve => { pause.timer = this.later(this.options.pollSettleMs ?? POLL_SETTLE_MS, resolve) })
        this.forget(pause.timer)
        this.dropSettleTimer()
        this.held = []
        this.replies.length = 0
    }

    private report (phase: XyModemProgress['phase'], sent: number): void {
        this.options.onProgress?.({ phase, sent, total: this.transport.size })
    }

    private checkStopped (): void {
        if (this.cancelled) {
            throw new Stopped('cancelled')
        }
        if (this.refused) {
            throw new Stopped('refused')
        }
    }

    /** The next answer of the device, or null when none came in the time */
    private nextReply (timeoutMs: number): Promise<number | null> {
        if (this.replies.length) {
            return Promise.resolve(this.replies.shift()!)
        }
        return new Promise<number | null>(resolve => {
            // the timer is made by what will have to do away with it: kept where that can find it
            const pending: { timer: unknown } = { timer: null }
            const wake = (reply: number | null): void => {
                this.forget(pending.timer)
                this.waiting = this.waiting.filter(waiter => waiter !== wake)
                resolve(reply)
            }
            pending.timer = this.later(timeoutMs, () => wake(null))
            this.waiting.push(wake)
        })
    }

    /** Gives an answer of the device to the sending waiting for it, or keeps it for when it asks */
    private wake (reply: number): void {
        const waiter = this.waiting.shift()
        if (waiter) {
            waiter(reply)
        } else {
            this.replies.push(reply)
        }
    }

    private later (ms: number, callback: () => void): unknown {
        const handle = this.options.setTimer ? this.options.setTimer(callback, ms) : setTimeout(callback, ms)
        this.timers.add(handle)
        return handle
    }

    /** Does away with a timer, fired or not */
    private forget (handle: unknown): void {
        this.options.clearTimer?.(handle)
        this.timers.delete(handle)
    }

    private dropSettleTimer (): void {
        if (this.settleTimer !== null) {
            this.forget(this.settleTimer)
            this.settleTimer = null
        }
    }

    private now (): number {
        return this.options.now?.() ?? Date.now()
    }

    private get answerTimeoutMs (): number {
        return this.options.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS
    }

    private get tries (): number {
        return this.options.tries ?? DEFAULT_TRIES
    }

    /** What the device asked for the file with: 'C', or NAK; told to the sending by the waiting */
    private lastPoll: number = C
    private deviceAsked = false
}
