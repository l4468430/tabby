// Sharing a serial port of this machine over the network, as the server of RFC 2217: a terminal
// on another machine reads what the device says, writes to it, and sets the port as if the port
// were its own. One client at a time. Nothing of the app is needed here: the session of the port
// gives what the port can do, and is told what the client did.
import { createHash, timingSafeEqual } from 'crypto'
import { once } from 'events'
import { createServer, Server, Socket } from 'net'

import {
    COM_PORT_OPTION, Command, Control, DO, DONT, ModemState, Parity, Purge, Rfc2217Decoder, StopSize,
    SUPPRESS_GO_AHEAD, WILL, WONT, WORD_LINE, WORD_WANTED, answerOf, decodeBaudrate, encodeBaudrate,
    encodeCommand, encodeOption, escapeIac, parityNumber, stopSizeNumber,
} from './rfc2217'
import { FlowControl } from './networkPort'

/** How a port is set, as the client of a shared one asks for it */
export interface SharedPortSettings {
    baudRate: number
    dataBits: number
    parity: string
    stopBits: number
    flow: FlowControl
}

export interface SharedLines {
    dtr: boolean
    rts: boolean
    /** Whether Break is held */
    brk: boolean
}

export interface SharedModemState {
    cts: boolean
    dsr: boolean
    dcd: boolean
}

/** What sharing a port needs of it: the session of the port gives it */
export interface SharedSerialPort {
    /** Writes to the device what came from the client, as if it was typed here */
    input: (data: Buffer) => void
    readonly settings: SharedPortSettings
    /** Changes the rate of the open port; rejects when the port cannot do the new rate */
    changeBaudRate: (baudRate: number) => Promise<void>
    readonly lines: SharedLines
    /** Sets the lines named, leaving the others; rejects when the port cannot */
    setLines: (lines: Partial<SharedLines>) => Promise<void>
    /** What the port sees on its input lines; rejects when it has none to ask */
    modemState: () => Promise<SharedModemState>
    /** Throws away what the device sent and what has not been read yet */
    flush: () => Promise<void>
}

/** A request of the client's that the port could not carry out */
export type ShareFailure =
    | { what: 'baudRate', requested: number, error: unknown }
    | { what: 'lines', requested: Partial<SharedLines>, error: unknown }
    /** a setting that cannot be changed on an open port */
    | { what: 'setting', setting: 'dataBits' | 'parity' | 'stopBits' | 'flow', requested: number }
    /** the client does not read what is sent to it */
    | { what: 'slow' }

export interface ShareEvents {
    /** A client attached, by its address, or the one there was has left */
    client: (address: string | null) => void
    /** A connection was turned away: a client is served already, or its word was not the one set */
    turnedAway: (address: string, why: 'busy' | 'word') => void
    /** The client changed something of the port */
    changed: (what: 'baudRate' | 'dtr' | 'rts' | 'break', value: number | boolean) => void
    /** A request of the client's the port could not carry out */
    failed: (failure: ShareFailure) => void
}

export interface ShareListenOptions {
    host: string
    /** 0 for any port that is free */
    port: number
    /**
     * The word a client has to say first. This is not RFC 2217's, which has none: set, only a
     * client of this app comes in, one that does not say it is turned away.
     */
    word?: string
}

export interface ShareAddress {
    host: string
    port: number
}

/** How long a client has to say the word */
const WORD_TIMEOUT = 5000
/** The word's line is no longer than this */
const WORD_LINE_LIMIT = 200
/** How often the input lines of the port are looked at while a client is attached */
const MODEM_POLL_INTERVAL = 250
/** Most kept for a client that asked for the data to be held */
const HELD_LIMIT = 1024 * 1024
/** Most left unsent to a client before it is let go: it does not read */
const UNSENT_LIMIT = 8 * 1024 * 1024

const NO_ARGUMENT = Buffer.alloc(0)
const of = (...bytes: number[]): Buffer => Buffer.from(bytes)

function flowNumber (flow: FlowControl): number {
    return flow === 'hardware' ? Control.flowHardware : flow === 'xonxoff' ? Control.flowXonXoff : Control.flowNone
}

/** The port's input lines in the bits of the protocol */
function modemBits (state: SharedModemState): number {
    return (state.cts ? ModemState.cts : 0) | (state.dsr ? ModemState.dsr : 0) | (state.dcd ? ModemState.cd : 0)
}

/** Whether two words are the same, in the same time whatever they are */
function sameWord (said: string, word: string): boolean {
    const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest()
    return timingSafeEqual(digest(said), digest(word))
}

function addressOf (socket: Socket): string {
    return `${socket.remoteAddress ?? '?'}:${socket.remotePort ?? '?'}`
}

/** The one client of the server while it is attached */
class SharedClient {
    /** The client said DO: it takes what the server tells it of the port unasked */
    private accepts = false
    /** The client said WILL: it sends the option's commands, and is answered */
    private speaks = false
    private announced = false
    /** A command of the client's is being carried out: what it changes is not told as if it changed here */
    private applying = false
    private modemMask = 0xff
    /** The client asked for the data to be held */
    private suspended = false
    private held: Buffer[] = []
    private heldLength = 0
    private modem: SharedModemState | null = null
    private modemByte = 0
    private polling = false
    private closed = false
    /** The commands of the client are dealt with one at a time, in the order they came */
    private dealing: Promise<void> = Promise.resolve()
    private wordState: 'none' | 'awaiting' | 'passed' = 'none'
    private saidSoFar = ''
    private wordTimer: ReturnType<typeof setTimeout> | null = null
    private readonly word: string | undefined
    private readonly pollTimer: ReturnType<typeof setInterval>
    private readonly decoder = new Rfc2217Decoder({
        data: data => this.port.input(data),
        command: (command, argument) => {
            this.dealing = this.dealing.then(() => this.handle(command, argument)).catch(() => undefined)
        },
        option: (verb, option) => this.negotiate(verb, option),
    })

    constructor (
        private readonly socket: Socket,
        public readonly address: string,
        private readonly port: SharedSerialPort,
        private readonly events: ShareEvents,
        word: string | undefined,
        /** The client left: the server has none */
        private readonly gone: () => void,
        /** The client changed the port: the server notes what the port went on with */
        private readonly note: () => void,
    ) {
        socket.setNoDelay(true)
        socket.on('data', (data: Buffer) => this.receive(data))
        // a client gone while the word is waited for was not let in for want of it
        socket.on('error', () => this.close(this.wordState === 'awaiting'))
        socket.on('close', () => this.close(this.wordState === 'awaiting'))
        this.word = word
        // what the server is willing to do: the option itself, and no go-ahead between the data
        this.write(Buffer.concat([encodeOption(WILL, COM_PORT_OPTION), encodeOption(WILL, SUPPRESS_GO_AHEAD)]))
        if (word) {
            // it says that the word is wanted, and waits for it before anything else
            this.wordState = 'awaiting'
            this.write(encodeCommand(WORD_WANTED))
            this.wordTimer = setTimeout(() => this.turnAway(), WORD_TIMEOUT)
        } else {
            this.announce()
        }
        this.pollTimer = setInterval(() => { void this.pollModem() }, MODEM_POLL_INTERVAL)
        void this.pollModem()
    }

    /** A command of the client's is being carried out, so a change of the port is its doing */
    get isApplying (): boolean {
        return this.applying
    }

    /** The client is let in: it said the word when one was wanted, so it is told of and served */
    get admitted (): boolean {
        return this.announced
    }

    /** What the device said */
    output (data: Buffer): void {
        if (this.closed) {
            return
        }
        if (this.suspended) {
            this.hold(data)
            return
        }
        this.send(data)
    }

    /** The port was set from here meanwhile: the client is told what changed */
    settingsChanged (before: SharedPortSettings): void {
        if (this.closed || this.applying) {
            return
        }
        const now = this.port.settings
        if (now.baudRate !== before.baudRate) {
            this.notify(Command.setBaudrate, encodeBaudrate(now.baudRate))
        }
        if (now.dataBits !== before.dataBits) {
            this.notify(Command.setDatasize, of(now.dataBits))
        }
        if (now.parity !== before.parity) {
            this.notify(Command.setParity, of(parityNumber(now.parity) ?? Parity.none))
        }
        if (now.stopBits !== before.stopBits) {
            this.notify(Command.setStopsize, of(stopSizeNumber(now.stopBits) ?? StopSize.one))
        }
        if (now.flow !== before.flow) {
            this.notify(Command.setControl, of(flowNumber(now.flow)))
        }
    }

    /** The lines of the port were set from here meanwhile */
    linesChanged (before: SharedLines): void {
        if (this.closed || this.applying) {
            return
        }
        const now = this.port.lines
        if (now.dtr !== before.dtr) {
            this.notify(Command.setControl, of(now.dtr ? Control.dtrOn : Control.dtrOff))
        }
        if (now.rts !== before.rts) {
            this.notify(Command.setControl, of(now.rts ? Control.rtsOn : Control.rtsOff))
        }
        if (now.brk !== before.brk) {
            this.notify(Command.setControl, of(now.brk ? Control.breakOn : Control.breakOff))
        }
    }

    /**
     * The client is done with. One not let in for want of the word is said to have been turned
     * away, as it is whether it said another, said none in time, or went before saying any.
     */
    close (forWantOfTheWord = false): void {
        if (this.closed) {
            return
        }
        this.closed = true
        clearInterval(this.pollTimer)
        if (this.wordTimer !== null) {
            clearTimeout(this.wordTimer)
        }
        if (forWantOfTheWord) {
            this.events.turnedAway(this.address, 'word')
        }
        this.socket.destroy()
        if (this.announced) {
            this.events.client(null)
        }
        this.gone()
    }

    private announce (): void {
        this.announced = true
        this.events.client(this.address)
    }

    /** The client is not let in: no word was said that is the one set */
    private turnAway (): void {
        this.close(true)
    }

    private receive (data: Buffer): void {
        if (this.closed) {
            return
        }
        if (this.wordState === 'awaiting') {
            // the word is the first line; what comes after it is the protocol's
            this.saidSoFar += data.toString('latin1')
            const end = this.saidSoFar.indexOf('\n')
            if (end < 0) {
                if (this.saidSoFar.length > WORD_LINE_LIMIT) {
                    this.turnAway()
                }
                return
            }
            const line = this.saidSoFar.slice(0, end).trim()
            const rest = Buffer.from(this.saidSoFar.slice(end + 1), 'latin1')
            this.saidSoFar = ''
            if (this.wordTimer !== null) {
                clearTimeout(this.wordTimer)
                this.wordTimer = null
            }
            const said = this.word
            if (!line.startsWith(WORD_LINE) || said === undefined || !sameWord(line.slice(WORD_LINE.length), said)) {
                this.turnAway()
                return
            }
            this.wordState = 'passed'
            this.announce()
            this.decoder.push(rest)
            return
        }
        this.decoder.push(data)
    }

    private negotiate (verb: number, option: number): void {
        switch (verb) {
            case WILL:
                // a client that will send the option's commands, or that will do without go-aheads, is had
                if (option === COM_PORT_OPTION) {
                    this.speaks = true
                }
                this.write(encodeOption(option === COM_PORT_OPTION || option === SUPPRESS_GO_AHEAD ? DO : DONT, option))
                return
            case DO:
                if (option === COM_PORT_OPTION) {
                    this.accepts = true
                    // the client takes what the port is: its lines are told first
                    void this.pollModem(true)
                } else if (option !== SUPPRESS_GO_AHEAD) {
                    // the echo of what is sent is the device's own: the server does not echo
                    this.write(encodeOption(WONT, option))
                }
                return
            case DONT:
                if (option === COM_PORT_OPTION) {
                    this.accepts = false
                }
                return
            case WONT:
                if (option === COM_PORT_OPTION) {
                    this.speaks = false
                    this.write(encodeOption(DONT, option))
                }
        }
    }

    /** A command of the client's. Each is answered once it is dealt with, with what the port has */
    private async handle (command: number, argument: Buffer): Promise<void> {
        if (this.closed) {
            return
        }
        const settings = this.port.settings
        switch (command) {
            case Command.setBaudrate:
                return this.setBaudrate(decodeBaudrate(argument) ?? 0)
            // the size of the bytes cannot be changed on an open port: the port says what it has
            case Command.setDatasize:
                return this.keepSetting(Command.setDatasize, 'dataBits', settings.dataBits, argument[0])
            case Command.setParity:
                return this.keepSetting(Command.setParity, 'parity', parityNumber(settings.parity) ?? Parity.none, argument[0])
            case Command.setStopsize:
                return this.keepSetting(Command.setStopsize, 'stopBits', stopSizeNumber(settings.stopBits) ?? StopSize.one, argument[0])
            case Command.setControl:
                return this.setControl(argument[0])
            case Command.notifyModemstate:
                // from a client this asks for the state of the lines
                return this.pollModem(true)
            case Command.setModemstateMask:
                this.modemMask = argument.length ? argument[0] : 0xff
                return
            case Command.setLinestateMask:
                // the state of the line is not told: the mask is taken, and nothing more
                return
            case Command.flowcontrolSuspend:
                this.suspended = true
                return this.answer(Command.flowcontrolSuspend)
            case Command.flowcontrolResume: {
                this.suspended = false
                this.answer(Command.flowcontrolResume)
                const held = this.held
                this.held = []
                this.heldLength = 0
                for (const data of held) {
                    this.send(data)
                }
                return
            }
            case Command.purgeData: {
                const selector = argument.length ? argument[0] : Purge.bothBuffers
                if (selector !== Purge.transmitBuffer) {
                    await this.port.flush().catch(() => undefined)
                }
                return this.answer(Command.purgeData, of(selector))
            }
            default:
                // the client's word about itself, and what else it may say: nothing is done with it
        }
    }

    private async setBaudrate (requested: number): Promise<void> {
        const current = this.port.settings.baudRate
        if (!requested || requested === current) {
            return this.answer(Command.setBaudrate, encodeBaudrate(current))
        }
        this.applying = true
        let done = false
        try {
            await this.port.changeBaudRate(requested)
            done = true
        } catch (error) {
            // the port could not: it says what rate it went on with
            this.events.failed({ what: 'baudRate', requested, error })
        } finally {
            this.applying = false
        }
        if (!done) {
            return this.answer(Command.setBaudrate, encodeBaudrate(this.port.settings.baudRate))
        }
        this.events.changed('baudRate', requested)
        this.note()
        return this.answer(Command.setBaudrate, encodeBaudrate(requested))
    }

    private keepSetting (command: number, setting: 'dataBits' | 'parity' | 'stopBits', current: number, requested: number | undefined): Promise<void> {
        if (requested && requested !== current) {
            this.events.failed({ what: 'setting', setting, requested })
        }
        return this.answer(command, of(current))
    }

    private async setControl (value: number | undefined): Promise<void> {
        const lines = this.port.lines
        switch (value) {
            case Control.requestFlow:
                return this.answer(Command.setControl, of(flowNumber(this.port.settings.flow)))
            case Control.requestInboundFlow:
                return this.answer(Command.setControl, of(Control.inboundFlowNone))
            case Control.flowNone:
            case Control.flowXonXoff:
            case Control.flowHardware: {
                const current = flowNumber(this.port.settings.flow)
                if (value !== current) {
                    this.events.failed({ what: 'setting', setting: 'flow', requested: value })
                }
                return this.answer(Command.setControl, of(current))
            }
            case Control.requestBreak:
                return this.answer(Command.setControl, of(lines.brk ? Control.breakOn : Control.breakOff))
            case Control.requestDtr:
                return this.answer(Command.setControl, of(lines.dtr ? Control.dtrOn : Control.dtrOff))
            case Control.requestRts:
                return this.answer(Command.setControl, of(lines.rts ? Control.rtsOn : Control.rtsOff))
            case Control.breakOn:
            case Control.breakOff:
                return this.putLines({ brk: value === Control.breakOn }, value, 'break')
            case Control.dtrOn:
            case Control.dtrOff:
                return this.putLines({ dtr: value === Control.dtrOn }, value, 'dtr')
            case Control.rtsOn:
            case Control.rtsOff:
                return this.putLines({ rts: value === Control.rtsOn }, value, 'rts')
            default:
                // flow control by DCD, DTR or DSR: the port does not have it
        }
    }

    /** Sets lines as the client asked, and answers with what the port then has */
    private async putLines (lines: Partial<SharedLines>, asked: number, what: 'dtr' | 'rts' | 'break'): Promise<void> {
        this.applying = true
        let done = false
        try {
            await this.port.setLines(lines)
            done = true
        } catch (error) {
            // the port would not: it says what lines it has
            this.events.failed({ what: 'lines', requested: lines, error })
        } finally {
            this.applying = false
        }
        if (!done) {
            return this.setControl(what === 'break' ? Control.requestBreak : what === 'dtr' ? Control.requestDtr : Control.requestRts)
        }
        this.events.changed(what, what === 'break' ? !!lines.brk : what === 'dtr' ? !!lines.dtr : !!lines.rts)
        this.note()
        return this.answer(Command.setControl, of(asked))
    }

    /** Looks at the input lines of the port, and tells the client of what changed when the client wants to know */
    private async pollModem (asked = false): Promise<void> {
        if (this.polling || this.closed) {
            return
        }
        this.polling = true
        try {
            const state = await this.port.modemState()
            const bits = modemBits(state)
            const known = this.modem !== null
            const changed = known ? bits ^ this.modemByte : 0
            this.modem = state
            this.modemByte = bits
            if (!asked && (!known || !changed)) {
                return
            }
            // the low bits say which of the lines just changed
            const deltas = (changed & ModemState.cts ? ModemState.ctsChanged : 0) |
                (changed & ModemState.dsr ? ModemState.dsrChanged : 0) |
                (changed & ModemState.cd ? ModemState.cdChanged : 0)
            if (asked || (changed & this.modemMask)) {
                await this.notify(Command.notifyModemstate, of(bits | deltas))
            }
        } catch {
            // a port without lines to ask: the client is told nothing of them
        } finally {
            this.polling = false
        }
    }

    /** Tells the client of the port though it did not ask: only to one that takes it */
    private notify (command: number, argument: Buffer = NO_ARGUMENT): Promise<void> {
        if (this.accepts) {
            this.write(encodeCommand(answerOf(command), argument))
        }
        return Promise.resolve()
    }

    /** Answers a command of the client's, in the number the server answers in */
    private answer (command: number, argument: Buffer = NO_ARGUMENT): Promise<void> {
        if (this.accepts || this.speaks) {
            this.write(encodeCommand(answerOf(command), argument))
        }
        return Promise.resolve()
    }

    /** Protocol's own bytes */
    private write (data: Buffer): void {
        if (!this.closed) {
            this.socket.write(data)
        }
    }

    /** Data of the device, its IACs doubled */
    private send (data: Buffer): void {
        if (this.closed) {
            return
        }
        if (this.socket.writableLength > UNSENT_LIMIT) {
            this.events.failed({ what: 'slow' })
            this.close()
            return
        }
        this.socket.write(escapeIac(data))
    }

    /** Keeps data for a client that asked for it to be held; the oldest is let go of past the limit */
    private hold (data: Buffer): void {
        this.held.push(data)
        this.heldLength += data.length
        while (this.heldLength > HELD_LIMIT && this.held.length > 1) {
            this.heldLength -= this.held[0].length
            this.held.shift()
        }
    }
}

/** The server of RFC 2217 for one open serial port */
export class SerialShareServer {
    private listener: Server | null = null
    private client: SharedClient | null = null
    private settingsSeen: SharedPortSettings = { ...this.port.settings }
    private linesSeen: SharedLines = { ...this.port.lines }

    constructor (private readonly port: SharedSerialPort, private readonly events: ShareEvents) { }

    get listening (): boolean {
        return !!this.listener?.listening
    }

    /** Where the server listens, as it was asked to */
    get address (): ShareAddress | null {
        const bound = this.listener?.address()
        if (!this.listener || !bound || typeof bound === 'string') {
            return null
        }
        return { host: this.listenerHost ?? bound.address, port: bound.port }
    }

    private listenerHost: string | null = null

    /** The client let in, by its address; null while none is, or one waits to say the word */
    get clientAddress (): string | null {
        const client = this.client
        return client?.admitted ? client.address : null
    }

    /** A connection is being dealt with, let in or waiting to be */
    get busy (): boolean {
        return this.client !== null
    }

    /** Listens for a client; tells where, the port being one that is free when 0 was asked for */
    async listen (options: ShareListenOptions): Promise<ShareAddress> {
        const listener = this.listener = createServer(socket => this.accept(socket, options.word))
        try {
            // this fails too when the listener says it cannot listen, as when the port is taken
            const listening = once(listener, 'listening')
            listening.catch(() => undefined)
            listener.listen(options.port, options.host)
            await listening
        } catch (error) {
            this.listener = null
            throw error
        }
        this.listenerHost = options.host
        listener.on('error', () => { void this.stop() })
        return { host: options.host, port: this.address?.port ?? options.port }
    }

    private accept (socket: Socket, word: string | undefined): void {
        const address = addressOf(socket)
        if (this.client) {
            socket.destroy()
            this.events.turnedAway(address, 'busy')
            return
        }
        const client = new SharedClient(socket, address, this.port, this.events, word, () => {
            if (this.client === client) {
                this.client = null
            }
        }, () => this.note())
        this.client = client
    }

    /** Notes what the port has, so that a change of it from here is told, and only that */
    private note (): void {
        this.settingsSeen = { ...this.port.settings }
        this.linesSeen = { ...this.port.lines }
    }

    /** What the device said */
    deviceOutput (data: Buffer): void {
        this.client?.output(data)
    }

    /** The port was set from here: the client is told of what changed */
    settingsChanged (): void {
        this.client?.settingsChanged(this.settingsSeen)
        this.note()
    }

    /** The lines of the port were set from here */
    linesChanged (): void {
        this.client?.linesChanged(this.linesSeen)
        this.note()
    }

    /** Stops listening, and lets the client go */
    async stop (): Promise<void> {
        const listener = this.listener
        this.listener = null
        this.listenerHost = null
        this.client?.close()
        this.client = null
        if (!listener) {
            return
        }
        await new Promise<void>(resolve => listener.close(() => resolve()))
    }
}
