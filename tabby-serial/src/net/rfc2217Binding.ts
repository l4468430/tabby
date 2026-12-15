// A serial port that is not on this machine, but at a server of RFC 2217, used as if it were one
// of this machine's: what the serial port library asks of a port is asked of the server over a TCP
// connection, and what the device says comes back the same way. A server that speaks no RFC 2217
// is a plain connection: the data goes both ways, and nothing else is done from here.
import { once } from 'events'
import { Socket } from 'net'
import type {
    BindingInterface, BindingPortInterface, OpenOptions, PortInfo, PortStatus, SetOptions, UpdateOptions,
} from '@serialport/bindings-interface'
import {
    COM_PORT_OPTION, Command, Control, DO, DONT, ModemState, Parity, Purge, Rfc2217Decoder, StopSize,
    SUPPRESS_GO_AHEAD, WILL, WONT, WORD_LINE, WORD_WANTED, answerOf, decodeBaudrate, encodeBaudrate,
    encodeCommand, encodeOption, escapeIac, parityName, parityNumber, stopSizeNumber, stopSizeValue,
} from './rfc2217'
import {
    NETWORK_PORT_PREFIX, FlowControl, NetworkPortError, NetworkSerialTarget, networkFailureOf, networkPortName,
    parseNetworkPort,
} from './networkPort'

/** How long things are waited for, in milliseconds */
export interface NetworkTimeouts {
    /** The connection to be made */
    connect: number
    /** The server to say whether it speaks RFC 2217, and to ask for the word when it wants one */
    negotiate: number
    /** The answer to a command */
    answer: number
}

export const NETWORK_TIMEOUTS: NetworkTimeouts = { connect: 10000, negotiate: 2000, answer: 2000 }

export interface Rfc2217BindingOptions {
    /** The word to say when the server asks for one; a server that does not ask is not told it */
    word?: string
    /** How long things are waited for; the usual when left out */
    timeouts?: Partial<NetworkTimeouts>
    /** The socket to connect with; one is made when left out */
    socket?: Socket
}

/** A setting of a port on another machine, as it is spoken of */
export type NetworkSetting = 'baudRate' | 'dataBits' | 'parity' | 'stopBits' | 'flow' | 'dtr' | 'rts'

/** What the server changed of the port from there; `brk` is Break, as the library spells it */
export type NetworkChange = 'baudRate' | 'dtr' | 'rts' | 'brk'

/** A setting the server kept other than it was asked for */
export interface NetworkAdjustment {
    setting: NetworkSetting
    /** What was asked for */
    asked: string
    /** What the server has */
    kept: string
}

type Line = 'dtr' | 'rts' | 'brk'

const NO_ARGUMENT = Buffer.alloc(0)
const of = (...bytes: number[]): Buffer => Buffer.from(bytes)

function flowNumber (flow: FlowControl): number {
    return flow === 'hardware' ? Control.flowHardware : flow === 'xonxoff' ? Control.flowXonXoff : Control.flowNone
}

function flowOf (number: number): FlowControl | null {
    return number === Control.flowHardware ? 'hardware' : number === Control.flowXonXoff ? 'xonxoff' : number === Control.flowNone ? 'none' : null
}

/** The flow control a port is opened with, as the library gives it */
function flowOfOptions (options: OpenOptions): FlowControl {
    if (options.rtscts) {
        return 'hardware'
    }
    return options.xon === true || options.xoff === true ? 'xonxoff' : 'none'
}

/** The input lines of the port in the bits the protocol carries them in */
function modemOf (argument: Buffer): PortStatus {
    const bits = argument.length ? argument[0] : 0
    return {
        cts: !!(bits & ModemState.cts),
        dsr: !!(bits & ModemState.dsr),
        dcd: !!(bits & ModemState.cd),
    }
}

/** Which line a number of SET_CONTROL speaks of, when it is one of a line's states */
function lineOf (value: number): Line | null {
    if (value === Control.dtrOn || value === Control.dtrOff) {
        return 'dtr'
    }
    if (value === Control.rtsOn || value === Control.rtsOff) {
        return 'rts'
    }
    return value === Control.breakOn || value === Control.breakOff ? 'brk' : null
}

/** Whether a line's state is the raised one */
function isOn (value: number): boolean {
    return value === Control.dtrOn || value === Control.rtsOn || value === Control.breakOn
}

/** The number that asks for a line to be raised or lowered */
function stateCode (line: Line, on: boolean): number {
    if (line === 'dtr') {
        return on ? Control.dtrOn : Control.dtrOff
    }
    if (line === 'rts') {
        return on ? Control.rtsOn : Control.rtsOff
    }
    return on ? Control.breakOn : Control.breakOff
}

/** The error a read or a write is let go with when the port was closed from here; the library knows it by `canceled` */
function canceledError (): Error {
    return Object.assign(new Error('The port is closed'), { canceled: true })
}

interface Reading {
    buffer: Buffer
    offset: number
    length: number
    resolve: (result: { buffer: Buffer, bytesRead: number }) => void
    reject: (error: Error) => void
}

/** One waiting for the server's answer of a number */
interface Waiting {
    resolve: (argument: Buffer) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

/** What the port has, in the numbers of the protocol */
interface KeptSettings {
    baudRate: number
    dataBits: number
    parity: number
    stopBits: number
    flow: number
}

export class Rfc2217Port implements BindingPortInterface {
    readonly openOptions: Required<OpenOptions>
    /** `host:port`, the address as it is shown */
    readonly address: string
    /** Settings the server kept other than as asked for, when the port was opened */
    readonly adjusted: NetworkAdjustment[] = []
    /** Called when the server changed the port from there: its rate, or one of its lines */
    onChanged: ((what: NetworkChange) => void) | null = null

    private readonly decoder: Rfc2217Decoder
    private readonly word: string | undefined
    private state: 'opening' | 'open' | 'ended' | 'closed' = 'opening'
    /** Why the connection ended, once it did */
    private failure: NetworkPortError | null = null
    /** Whether the server speaks RFC 2217; known once the port is open */
    private speaks = false
    /** The server asked for the word */
    private wordAsked = false
    /** A word was given: nothing of the protocol is said until it was, or until the server is known not to ask */
    private wordFirst = false
    /** The word was said, and the server has said something since: it was the word the server wants */
    private wordSaid = false
    private heardSinceWord = false
    private readonly early: (Buffer | string)[] = []
    private readonly reads: Reading[] = []
    private readonly waiters = new Map<number, Waiting[]>()
    private readonly held: Buffer[] = []
    private heldLength = 0
    private readonly kept: KeptSettings
    private readonly lineStates: Record<Line, boolean> = { dtr: true, rts: true, brk: false }
    private modem: PortStatus = { cts: false, dsr: false, dcd: false }
    /** What the server said of the option when it said it before it was waited for */
    private willKnown: boolean | null = null
    private willWaiter: { resolve: (speaks: boolean) => void, timer: ReturnType<typeof setTimeout> } | null = null

    private constructor (
        private readonly socket: Socket,
        target: NetworkSerialTarget,
        options: OpenOptions,
        binding: Rfc2217BindingOptions,
        private readonly timeouts: NetworkTimeouts,
    ) {
        this.address = networkPortName(target).slice(NETWORK_PORT_PREFIX.length)
        // what the library leaves out is the usual; what it leaves out comes as undefined
        const given = options
        this.openOptions = {
            path: given.path,
            baudRate: given.baudRate,
            dataBits: given.dataBits ?? 8,
            lock: given.lock ?? true,
            stopBits: given.stopBits ?? 1,
            parity: given.parity ?? 'none',
            rtscts: given.rtscts ?? false,
            xon: given.xon ?? false,
            xoff: given.xoff ?? false,
            xany: given.xany ?? false,
            hupcl: given.hupcl ?? true,
        }
        this.word = binding.word
        this.wordFirst = !!binding.word
        this.kept = {
            baudRate: this.openOptions.baudRate,
            dataBits: this.openOptions.dataBits,
            parity: parityNumber(this.openOptions.parity) ?? Parity.none,
            stopBits: stopSizeNumber(this.openOptions.stopBits) ?? StopSize.one,
            flow: flowNumber(flowOfOptions(this.openOptions)),
        }
        this.decoder = new Rfc2217Decoder({
            data: data => this.deliver(data),
            command: (command, argument) => this.answered(command, argument),
            option: (verb, option) => this.offered(verb, option),
        })
        // until the server is known to speak telnet, a 0xFF of the data is given as one
        this.decoder.keepUnknownCommands = true
        socket.setNoDelay(true)
        socket.on('data', (data: Buffer) => this.received(data))
        socket.on('error', (error: Error & { code?: string }) => this.ended(new NetworkPortError(networkFailureOf(error.code), error.message)))
        socket.on('close', () => this.ended(new NetworkPortError('closed', `The server closed the connection to ${this.address}`)))
        socket.on('end', () => this.socket.destroy())
    }

    /** Connects to the server and has the port set as asked; what cannot be is thrown as a `NetworkPortError` */
    static async open (target: NetworkSerialTarget, options: OpenOptions, binding: Rfc2217BindingOptions = {}): Promise<Rfc2217Port> {
        const port = new Rfc2217Port(binding.socket ?? new Socket(), target, options, binding, { ...NETWORK_TIMEOUTS, ...binding.timeouts })
        try {
            await port.connect(target)
            await port.negotiate()
        } catch (error) {
            port.dispose()
            throw error
        }
        port.state = 'open'
        return port
    }

    /** Whether the server speaks RFC 2217; when it does not, only the data goes over */
    get speaksRfc2217 (): boolean {
        return this.speaks
    }

    /** A word was given, and the server did not ask for it: it was not said */
    get wordUnsaid (): boolean {
        return !!this.word && !this.wordAsked
    }

    /**
     * Why the port ended when the server ended it: null while it is open, and when it was closed
     * from here. Kept after the library has closed the port for it, as it does once it is told of
     * the disconnect: what is said of the end is read then.
     */
    get endedBy (): NetworkPortError | null {
        return this.failure
    }

    /** The lines as the server last said it has them: DTR, RTS, and whether Break is held */
    get lines (): Record<Line, boolean> {
        return { ...this.lineStates }
    }

    /** Open until closed from here, as the library needs it: a port the server ended is closed by the library once it is told */
    get isOpen (): boolean {
        return this.state === 'open' || this.state === 'ended'
    }

    /** Whether the connection is there to be written to */
    private get live (): boolean {
        return this.state === 'opening' || this.state === 'open'
    }

    read (buffer: Buffer, offset: number, length: number): Promise<{ buffer: Buffer, bytesRead: number }> {
        if (this.state === 'ended') {
            return Promise.reject(this.failure ?? new NetworkPortError('closed', 'The connection ended'))
        }
        if (this.state !== 'open') {
            return Promise.reject(canceledError())
        }
        if (this.heldLength) {
            const data = this.take(length)
            data.copy(buffer, offset)
            return Promise.resolve({ buffer, bytesRead: data.length })
        }
        return new Promise((resolve, reject) => {
            this.reads.push({ buffer, offset, length, resolve, reject })
        })
    }

    write (buffer: Buffer): Promise<void> {
        if (!this.live) {
            return Promise.reject(this.failure ?? canceledError())
        }
        return new Promise<void>((resolve, reject) => {
            // a 0xFF of the data is doubled on the wire, where the server tells the protocol's from it
            this.socket.write(this.speaks ? escapeIac(buffer) : buffer, error => {
                if (error) {
                    reject(this.failure ?? new NetworkPortError('closed', error.message))
                } else {
                    resolve()
                }
            })
        })
    }

    /** Changes the rate; rejects when the server keeps another, saying which */
    async update (options: UpdateOptions): Promise<void> {
        if (!this.speaks) {
            throw this.unsupported('baud rate')
        }
        const answer = await this.ask(Command.setBaudrate, encodeBaudrate(options.baudRate))
        const rate = decodeBaudrate(answer)
        if (rate === null || rate === options.baudRate) {
            if (rate !== null) {
                this.kept.baudRate = rate
            }
            return
        }
        this.kept.baudRate = rate
        throw new NetworkPortError('rejected', `The server kept the baud rate at ${rate}`, rate, 'baudRate')
    }

    /** Sets Break, DTR and RTS as asked — only what changed is asked for; rejects when the server keeps another */
    async set (options: SetOptions): Promise<void> {
        if (!this.speaks) {
            throw this.unsupported('lines')
        }
        // CTS and DSR are the device's lines to speak of, not this end's to set: they are left alone
        const asked: { what: Line, on: boolean, code: number }[] = []
        const lines: [keyof SetOptions, Line][] = [['brk', 'brk'], ['dtr', 'dtr'], ['rts', 'rts']]
        for (const [key, line] of lines) {
            const on = options[key]
            if (typeof on === 'boolean' && on !== this.lineStates[line]) {
                asked.push({ what: line, on, code: stateCode(line, on) })
            }
        }
        // all are asked for at once: the server answers each in its turn
        const answers = await Promise.all(asked.map(line => this.ask(Command.setControl, of(line.code))))
        for (const [at, line] of asked.entries()) {
            const kept = this.lineKept(line.what, answers[at])
            if (kept !== null && kept !== (line.on ? 'on' : 'off')) {
                throw new NetworkPortError('rejected', `The server kept ${line.what} ${kept}`, kept, line.what)
            }
        }
    }

    /** The input lines as the server last told of them; asked for anew when the server speaks, and the last told when it does not answer */
    async get (): Promise<PortStatus> {
        if (this.speaks && this.live) {
            try {
                this.modem = modemOf(await this.ask(Command.notifyModemstate))
            } catch {
                // the last told is given
            }
        }
        return { ...this.modem }
    }

    /** The rate the port has, as the server told of it last */
    async getBaudRate (): Promise<{ baudRate: number }> {
        return { baudRate: this.kept.baudRate }
    }

    /** Throws away what came and was not read yet, and what the server received and did not pass on */
    async flush (): Promise<void> {
        this.held.length = 0
        this.heldLength = 0
        if (this.speaks && this.live) {
            this.send(encodeCommand(Command.purgeData, of(Purge.receiveBuffer)))
        }
    }

    /** Resolves once what was written is given to the connection, or once that is not to be waited for any longer */
    drain (): Promise<void> {
        if (!this.live) {
            return Promise.reject(this.failure ?? canceledError())
        }
        if (!this.socket.writableLength) {
            return Promise.resolve()
        }
        // what is written is not held back for long, whatever is at the other end
        return once(this.socket, 'drain', { signal: AbortSignal.timeout(this.timeouts.answer) }).then(() => undefined, () => undefined)
    }

    close (): Promise<void> {
        if (this.isOpen) {
            this.dispose()
        }
        return Promise.resolve()
    }

    private connect (target: NetworkSerialTarget): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new NetworkPortError('timeout', `No connection to ${this.address} in ${this.timeouts.connect} ms`))
            }, this.timeouts.connect)
            const onError = (error: Error & { code?: string }): void => {
                clearTimeout(timer)
                reject(new NetworkPortError(networkFailureOf(error.code), error.message))
            }
            this.socket.once('connect', () => {
                clearTimeout(timer)
                this.socket.off('error', onError)
                resolve()
            })
            this.socket.once('error', onError)
            this.socket.connect(target.port, target.host)
        })
    }

    /** Has the server say whether it speaks the protocol, and the port set as asked when it does */
    private async negotiate (): Promise<void> {
        if (this.word) {
            // the server says it wants the word before anything else is; one that says nothing is not told it
            this.wordAsked = await this.awaitAnswer(WORD_WANTED, this.timeouts.negotiate).then(() => true, (error: NetworkPortError) => {
                if (error.reason !== 'timeout') {
                    throw error
                }
                return false
            })
            if (this.wordAsked) {
                this.socket.write(`${WORD_LINE}${this.word}\r\n`)
                this.wordSaid = true
            }
            // from here on what the protocol has to say goes out, in its turn
            this.wordFirst = false
            for (const data of this.early) {
                this.socket.write(data)
            }
            this.early.length = 0
        }
        this.writeOut(Buffer.concat([encodeOption(DO, COM_PORT_OPTION), encodeOption(WILL, COM_PORT_OPTION)]))
        if (!await this.speaksOrNot()) {
            if (!this.live) {
                throw this.failure ?? new NetworkPortError('closed', 'The connection ended')
            }
            return
        }
        this.speaks = true
        this.decoder.keepUnknownCommands = false
        await this.applySettings()
        // told of the input lines whenever they change
        this.send(encodeCommand(Command.setModemstateMask, of(0xff)))
    }

    /** Whether the server has the option: once it says, or in time with that it does not */
    private speaksOrNot (): Promise<boolean> {
        return new Promise<boolean>(resolve => {
            if (this.willKnown !== null) {
                resolve(this.willKnown)
                return
            }
            const timer = setTimeout(() => {
                this.willWaiter = null
                resolve(false)
            }, this.timeouts.negotiate)
            this.willWaiter = { resolve, timer }
        })
    }

    /** Asks for every setting of the port, and notes what the server keeps other than as asked for */
    private async applySettings (): Promise<void> {
        const { baudRate, dataBits, parity, stopBits } = this.openOptions
        const parityAsked = parityNumber(parity) ?? Parity.none
        const number = (argument: Buffer): number => argument.length ? argument[0] : 0
        await this.openSetting(Command.setBaudrate, encodeBaudrate(baudRate), 'baudRate', String(baudRate), argument => {
            const rate = decodeBaudrate(argument)
            if (rate === null) {
                return null
            }
            this.kept.baudRate = rate
            return String(rate)
        })
        await this.openSetting(Command.setDatasize, of(dataBits), 'dataBits', String(dataBits), argument => {
            const size = number(argument)
            if (size < 5 || size > 8) {
                return null
            }
            this.kept.dataBits = size
            return String(size)
        })
        await this.openSetting(Command.setParity, of(parityAsked), 'parity', parityName(parityAsked) ?? parity, argument => {
            const name = parityName(number(argument))
            if (!name) {
                return null
            }
            this.kept.parity = number(argument)
            return name
        })
        await this.openSetting(Command.setStopsize, of(stopSizeNumber(stopBits) ?? StopSize.one), 'stopBits', String(stopBits), argument => {
            const size = stopSizeValue(number(argument))
            if (size === undefined) {
                return null
            }
            this.kept.stopBits = number(argument)
            return String(size)
        })
        const flowAsked = flowNumber(flowOfOptions(this.openOptions))
        await this.openSetting(Command.setControl, of(flowAsked), 'flow', flowOf(flowAsked) ?? 'none', argument => {
            const name = flowOf(number(argument))
            if (!name) {
                return null
            }
            this.kept.flow = number(argument)
            return name
        })
        // a port opens with DTR and RTS raised, as one of this machine's does
        await this.openSetting(Command.setControl, of(Control.dtrOn), 'dtr', 'on', argument => this.lineKept('dtr', argument))
        await this.openSetting(Command.setControl, of(Control.rtsOn), 'rts', 'on', argument => this.lineKept('rts', argument))
    }

    /** Asks for a setting as the port is opened, and notes it when the server keeps another */
    private async openSetting (command: number, argument: Buffer, setting: NetworkSetting, asked: string, keep: (argument: Buffer) => string | null): Promise<void> {
        const kept = keep(await this.ask(command, argument))
        if (kept !== null && kept !== asked) {
            this.adjusted.push({ setting, asked, kept })
        }
    }

    /** Takes a line from the server's answer to a SET_CONTROL as the line it keeps; null when it names no state */
    private lineKept (what: Line, argument: Buffer): string | null {
        const value = argument.length ? argument[0] : 0
        if (lineOf(value) !== what) {
            return null
        }
        this.lineStates[what] = isOn(value)
        return isOn(value) ? 'on' : 'off'
    }

    private unsupported (what: string): NetworkPortError {
        return new NetworkPortError('unsupported', `The server speaks no RFC 2217: the ${what} cannot be set from here`)
    }

    private received (data: Buffer): void {
        this.heardSinceWord ||= this.wordSaid
        // the protocol is read while it is not known that the server speaks none, and when it speaks it
        if (this.speaks || this.state === 'opening') {
            this.decoder.push(data)
        } else {
            this.deliver(data)
        }
    }

    /** The server offered, or asked for, an option of telnet's */
    private offered (verb: number, option: number): void {
        if (option !== COM_PORT_OPTION) {
            // of the options of telnet this end has nothing to say, and says so; no go-ahead is had
            if (verb === WILL) {
                this.writeOut(encodeOption(option === SUPPRESS_GO_AHEAD ? DO : DONT, option))
            } else if (verb === DO) {
                this.writeOut(encodeOption(WONT, option))
            }
            return
        }
        if (verb !== WILL && verb !== WONT) {
            return
        }
        this.willKnown = verb === WILL
        const waiter = this.willWaiter
        if (waiter) {
            clearTimeout(waiter.timer)
            this.willWaiter = null
            waiter.resolve(this.willKnown)
        }
    }

    private answered (command: number, argument: Buffer): void {
        const queue = this.waiters.get(command)
        if (queue?.length) {
            const waiting = queue[0]
            queue.shift()
            clearTimeout(waiting.timer)
            waiting.resolve(argument)
            return
        }
        this.notified(command, argument)
    }

    /** What the server said though nothing was asked */
    private notified (command: number, argument: Buffer): void {
        if (command === WORD_WANTED && !this.word) {
            // the server wants a word and there is none to say: nothing else will do
            this.wordAsked = true
            this.ended(new NetworkPortError('word', `The server at ${this.address} asks for a word, and none was given`))
            return
        }
        if (command === answerOf(Command.setBaudrate)) {
            const rate = decodeBaudrate(argument)
            if (rate !== null) {
                this.kept.baudRate = rate
                this.onChanged?.('baudRate')
            }
        } else if (command === answerOf(Command.setControl)) {
            const value = argument.length ? argument[0] : 0
            const line = lineOf(value)
            if (line) {
                this.lineStates[line] = isOn(value)
                this.onChanged?.(line)
            }
        } else if (command === answerOf(Command.notifyModemstate)) {
            this.modem = modemOf(argument)
        }
        // the state of the line, or an answer to a command no longer waited for: nothing is done with it
    }

    /** Sends a command, and resolves with the argument of the server's answer */
    private ask (command: number, argument: Buffer = NO_ARGUMENT, timeoutMs = this.timeouts.answer): Promise<Buffer> {
        if (!this.live) {
            return Promise.reject(this.failure ?? canceledError())
        }
        const answered = this.awaitAnswer(answerOf(command), timeoutMs)
        this.send(encodeCommand(command, argument))
        return answered
    }

    /** Resolves with the argument of the server's next answer of that number; rejects when none comes in time, or the connection ends */
    private awaitAnswer (code: number, timeoutMs: number): Promise<Buffer> {
        return new Promise<Buffer>((resolve, reject) => {
            const waiting: Waiting = {
                resolve,
                reject,
                timer: setTimeout(() => {
                    this.unwait(code, waiting)
                    reject(new NetworkPortError('timeout', `The server did not answer number ${code} in time`))
                }, timeoutMs),
            }
            const queue = this.waiters.get(code)
            if (queue) {
                queue.push(waiting)
            } else {
                this.waiters.set(code, [waiting])
            }
        })
    }

    private unwait (code: number, waiting: Waiting): void {
        const queue = this.waiters.get(code)
        const at = queue?.indexOf(waiting) ?? -1
        if (queue && at >= 0) {
            queue.splice(at, 1)
        }
    }

    private rejectWaiting (error: Error): void {
        for (const queue of this.waiters.values()) {
            for (const waiting of queue.splice(0)) {
                clearTimeout(waiting.timer)
                waiting.reject(error)
            }
        }
        this.waiters.clear()
    }

    /** Protocol's own bytes */
    private send (command: Buffer): void {
        this.writeOut(command)
    }

    private writeOut (data: Buffer | string): void {
        if (!this.live) {
            return
        }
        if (this.wordFirst) {
            // the server wants the word before anything else: this waits for it to have gone
            this.early.push(data)
            return
        }
        this.socket.write(data)
    }

    private ended (failure: NetworkPortError): void {
        // closed from here already: the socket's going after is no end the server made
        if (this.state === 'closed') {
            return
        }
        // asked for the word, said it, and turned away without another word from the server: the word
        // was not the one the server wants. A server that went on, and closed later, closed for its own reasons.
        if (this.failure === null) {
            this.failure = this.wordSaid && !this.heardSinceWord && failure.reason === 'closed'
                ? new NetworkPortError('word', `The server at ${this.address} turned the connection away: the word was not the one it wants`)
                : failure
        }
        const why = this.failure
        this.socket.destroy()
        if (this.state === 'open') {
            this.state = 'ended'
            // what waits to be read is let go with it, which the library takes for the disconnect it is
            for (const reading of this.reads.splice(0)) {
                reading.reject(why)
            }
        }
        // what waits for the server's word is let go in any state, so that the opening ends
        this.rejectWaiting(why)
        const waiter = this.willWaiter
        if (waiter) {
            clearTimeout(waiter.timer)
            this.willWaiter = null
            waiter.resolve(false)
        }
    }

    /** Closes from here: what waits is let go as canceled, which the library does not take for a disconnect */
    private dispose (): void {
        this.state = 'closed'
        this.socket.destroy()
        const canceled = canceledError()
        for (const reading of this.reads.splice(0)) {
            reading.reject(canceled)
        }
        const waiter = this.willWaiter
        if (waiter) {
            clearTimeout(waiter.timer)
            this.willWaiter = null
            waiter.resolve(false)
        }
        this.rejectWaiting(canceled)
    }

    /** Gives what the device said to the reads waiting for it, and keeps the rest */
    private deliver (data: Buffer): void {
        let rest = data
        while (rest.length && this.reads.length) {
            const reading = this.reads[0]
            const count = Math.min(rest.length, reading.length)
            if (count > 0) {
                rest.copy(reading.buffer, reading.offset, 0, count)
                reading.resolve({ buffer: reading.buffer, bytesRead: count })
            } else {
                // the library never asks for no bytes; a read of none would never be done
                reading.reject(new Error('A read of no bytes was asked for'))
            }
            this.reads.shift()
            rest = rest.subarray(count)
        }
        if (rest.length) {
            this.hold(rest)
        }
    }

    private hold (data: Buffer): void {
        this.held.push(data)
        this.heldLength += data.length
    }

    /** Up to `length` bytes of what is kept, the oldest first */
    private take (length: number): Buffer {
        const all = this.held.length === 1 ? this.held[0] : Buffer.concat(this.held, this.heldLength)
        this.held.length = 0
        this.heldLength = 0
        const data = all.subarray(0, length)
        if (data.length < all.length) {
            this.hold(all.subarray(data.length))
        }
        return data
    }
}

/** The binding of the serial port library for a port on another machine, written `rfc2217://host:port` */
export class Rfc2217Binding implements BindingInterface<Rfc2217Port> {
    constructor (private readonly options: Rfc2217BindingOptions = {}) { }

    /** The ports of another machine are not this machine's to list */
    list (): Promise<PortInfo[]> {
        return Promise.resolve([])
    }

    async open (options: OpenOptions): Promise<Rfc2217Port> {
        const target = parseNetworkPort(options.path)
        if (!target) {
            throw new NetworkPortError('host', `${options.path} is not the address of a port on another machine`)
        }
        return Rfc2217Port.open(target, options, this.options)
    }
}
