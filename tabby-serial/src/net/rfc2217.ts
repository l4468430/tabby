// RFC 2217: a serial port at the far end of a telnet connection, its settings and its lines set
// from here. This is the protocol's own part: the numbers it speaks, and how its bytes are told
// from the data of the device. Nothing of Node or of the app is needed here.

/** Telnet's own bytes (RFC 854) */
export const IAC = 255
/** Subnegotiation Begin */
export const SB = 250
export const WILL = 251
export const WONT = 252
export const DO = 253
export const DONT = 254
/** Subnegotiation End */
export const SE = 240

/** The telnet option RFC 2217 is: the Com Port Control Option */
export const COM_PORT_OPTION = 44
/** The telnet option every server of it offers too, so that no go-ahead comes between the data */
export const SUPPRESS_GO_AHEAD = 3
/** The telnet option of a server that echoes what it is sent: the echo is the device's own */
export const ECHO = 1

/** What a client asks of a server; the server's answer to each is the same number and 100 more */
export const Command = {
    signature: 0,
    setBaudrate: 1,
    setDatasize: 2,
    setParity: 3,
    setStopsize: 4,
    setControl: 5,
    notifyLinestate: 6,
    notifyModemstate: 7,
    flowcontrolSuspend: 8,
    flowcontrolResume: 9,
    setLinestateMask: 10,
    setModemstateMask: 11,
    purgeData: 12,
} as const

/**
 * Not the RFC's, which has no word: the number this app's server says it with when a word is
 * wanted before anything else. It is the first thing said on the connection, so that a client
 * with a word set never says it to a server that does not ask.
 */
export const WORD_WANTED = 201
/** The line a client with the word says first, the word after it, and a line's end */
export const WORD_LINE = 'TABBY-SHARE '

/** The server's number for a command of the client's */
export function answerOf (command: number): number {
    return command + 100
}

/** What a SET_CONTROL carries */
export const Control = {
    requestFlow: 0,
    flowNone: 1,
    flowXonXoff: 2,
    flowHardware: 3,
    requestBreak: 4,
    breakOn: 5,
    breakOff: 6,
    requestDtr: 7,
    dtrOn: 8,
    dtrOff: 9,
    requestRts: 10,
    rtsOn: 11,
    rtsOff: 12,
    requestInboundFlow: 13,
    inboundFlowNone: 14,
    inboundFlowXonXoff: 15,
    inboundFlowHardware: 16,
} as const

/** What a PURGE_DATA carries */
export const Purge = {
    receiveBuffer: 1,
    transmitBuffer: 2,
    bothBuffers: 3,
} as const

/** The numbers of the parity; 0 asks for the one there is */
export const Parity = {
    request: 0,
    none: 1,
    odd: 2,
    even: 3,
    mark: 4,
    space: 5,
} as const

/** The numbers of the stop size. One and a half bits are 3 and two are 2: so says the RFC, and pyserial with it */
export const StopSize = {
    request: 0,
    one: 1,
    two: 2,
    oneAndAHalf: 3,
} as const

/** The bits of the modem state: the lines, and that each of them has just changed */
export const ModemState = {
    cts: 16,
    dsr: 32,
    ri: 64,
    cd: 128,
    ctsChanged: 1,
    dsrChanged: 2,
    riChanged: 4,
    cdChanged: 8,
} as const

/** The bits of the line state */
export const LineState = {
    dataReady: 1,
    overrun: 2,
    parity: 4,
    framing: 8,
    breakDetect: 16,
    holdingEmpty: 32,
    shiftEmpty: 64,
    timeout: 128,
} as const

const PARITY_NUMBERS: Record<string, number> = { none: Parity.none, odd: Parity.odd, even: Parity.even, mark: Parity.mark, space: Parity.space }
const PARITY_NAMES: Record<number, string> = { [Parity.none]: 'none', [Parity.odd]: 'odd', [Parity.even]: 'even', [Parity.mark]: 'mark', [Parity.space]: 'space' }
const STOP_SIZE_NUMBERS = new Map<number, number>([[1, StopSize.one], [2, StopSize.two], [1.5, StopSize.oneAndAHalf]])
const STOP_SIZE_VALUES = new Map<number, number>([[StopSize.one, 1], [StopSize.two, 2], [StopSize.oneAndAHalf, 1.5]])

/** The protocol's number for a parity as the app names it; undefined for one it has no number for */
export function parityNumber (parity: string): number | undefined {
    return PARITY_NUMBERS[String(parity).toLowerCase()]
}

/** A parity as the app names it, from the protocol's number */
export function parityName (number: number): string | undefined {
    return PARITY_NAMES[number]
}

/** The protocol's number for a number of stop bits */
export function stopSizeNumber (stopBits: number): number | undefined {
    return STOP_SIZE_NUMBERS.get(stopBits)
}

/** A number of stop bits, from the protocol's number */
export function stopSizeValue (number: number): number | undefined {
    return STOP_SIZE_VALUES.get(number)
}

const EMPTY = Buffer.alloc(0)

/** `data` with every IAC doubled, as it goes on the wire when it is data and not a command */
export function escapeIac (data: Buffer): Buffer {
    let count = 0
    for (const byte of data) {
        if (byte === IAC) {
            count++
        }
    }
    if (!count) {
        return data
    }
    const out = Buffer.alloc(data.length + count)
    let at = 0
    for (const byte of data) {
        out[at++] = byte
        if (byte === IAC) {
            out[at++] = IAC
        }
    }
    return out
}

/** A command as it goes on the wire: IAC SB COM-PORT-OPTION <command> <argument> IAC SE */
export function encodeCommand (command: number, argument: Buffer = EMPTY): Buffer {
    return Buffer.concat([
        Buffer.from([IAC, SB, COM_PORT_OPTION, command]),
        escapeIac(argument),
        Buffer.from([IAC, SE]),
    ])
}

/** IAC WILL, WONT, DO or DONT `option` */
export function encodeOption (verb: number, option: number): Buffer {
    return Buffer.from([IAC, verb, option])
}

/** A baud rate as the protocol carries it, in four bytes with the greatest first; 0 asks for the one there is */
export function encodeBaudrate (baudRate: number): Buffer {
    const out = Buffer.alloc(4)
    out.writeUInt32BE(Math.max(0, Math.floor(baudRate)))
    return out
}

/** The baud rate an argument carries, or null when it is not four bytes */
export function decodeBaudrate (argument: Buffer): number | null {
    return argument.length === 4 ? argument.readUInt32BE() : null
}

export interface Rfc2217Events {
    /** Data of the device, its IACs single again */
    data: (data: Buffer) => void
    /** A command with its argument, its IACs single again */
    command: (command: number, argument: Buffer) => void
    /** WILL, WONT, DO or DONT of a telnet option */
    option: (verb: number, option: number) => void
}

/**
 * Tells the protocol's bytes from the device's in what comes off a connection. A command that
 * comes in parts is put together before it is given, and an IAC that is data is one of two.
 */
export class Rfc2217Decoder {
    /**
     * Whether what follows an IAC that begins no command known here is kept as data, instead of
     * being let go of as telnet says to: for a stream that may not be telnet's at all, as long as
     * that is not known. A stream that is telnet's has it off.
     */
    keepUnknownCommands = false
    private state: 'data' | 'command' | 'option' | 'inSub' | 'inSubCommand' = 'data'
    private verb = 0
    /** The argument of the subnegotiation being read, without its command byte */
    private argument: number[] = []
    private held: Buffer[] = []
    private heldLength = 0

    constructor (private events: Rfc2217Events) { }

    push (chunk: Buffer): void {
        let at = 0
        while (at < chunk.length) {
            if (this.state === 'data') {
                // data, up to the next IAC: taken in one piece, as it is nearly all of what comes
                const iac = chunk.indexOf(IAC, at)
                if (iac < 0) {
                    this.hold(chunk.subarray(at))
                    at = chunk.length
                } else {
                    if (iac > at) {
                        this.hold(chunk.subarray(at, iac))
                    }
                    at = iac + 1
                    this.state = 'command'
                }
                continue
            }
            const byte = chunk[at++]
            if (this.state === 'command') {
                this.readCommand(byte)
            } else if (this.state === 'option') {
                this.state = 'data'
                this.release()
                this.events.option(this.verb, byte)
            } else if (this.state === 'inSub') {
                if (byte === IAC) {
                    this.state = 'inSubCommand'
                } else {
                    this.argument.push(byte)
                }
            } else if (byte === IAC) {
                this.argument.push(IAC)
                this.state = 'inSub'
            } else {
                // the subnegotiation ends here: with SE as it should, or with whatever else follows
                // the IAC, which is then read as the command it is
                this.state = 'data'
                this.deliver()
                if (byte !== SE) {
                    this.state = 'command'
                    this.readCommand(byte)
                }
            }
        }
        this.release()
    }

    private readCommand (byte: number): void {
        if (byte === IAC) {
            this.hold(Buffer.from([IAC]))
            this.state = 'data'
        } else if (byte === SB) {
            this.argument = []
            this.state = 'inSub'
        } else if (byte >= WILL && byte <= DONT) {
            this.verb = byte
            this.state = 'option'
        } else if (this.keepUnknownCommands) {
            this.hold(Buffer.from([IAC, byte]))
            this.state = 'data'
        } else {
            // another command of telnet's, SE or a go-ahead: nothing is done with it
            this.state = 'data'
        }
    }

    /** Gives the subnegotiation read, when it is one of this option's */
    private deliver (): void {
        this.state = 'data'
        if (this.argument.length < 2) {
            // nothing in it but the option, or nothing at all
            this.argument = []
            return
        }
        const option = this.argument[0]
        const command = this.argument[1]
        const argument = Buffer.from(this.argument.slice(2))
        this.argument = []
        this.release()
        if (option !== COM_PORT_OPTION) {
            // a subnegotiation of another telnet option
            return
        }
        this.events.command(command, argument)
    }

    private hold (data: Buffer): void {
        this.held.push(data)
        this.heldLength += data.length
    }

    /** Gives what was held to be given as data, in the order it came */
    private release (): void {
        if (!this.heldLength) {
            return
        }
        const data = this.held.length === 1 ? this.held[0] : Buffer.concat(this.held, this.heldLength)
        this.held = []
        this.heldLength = 0
        this.events.data(data)
    }
}
