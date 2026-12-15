import assert from 'node:assert/strict'
import { createServer, Server, Socket } from 'net'
import { SerialPortStream } from '@serialport/stream'
import { test } from 'node:test'

import { Rfc2217Decoder, Rfc2217Events, WORD_LINE, WORD_WANTED } from '../src/net/rfc2217'
import { NetworkPortError, NetworkSerialTarget } from '../src/net/networkPort'
import { Rfc2217Binding, Rfc2217BindingOptions, Rfc2217Port } from '../src/net/rfc2217Binding'
import {
    SerialShareServer, ShareEvents, SharedLines, SharedModemState, SharedPortSettings, SharedSerialPort,
} from '../src/net/serialShareServer'

const hex = (data: Buffer): string => data.toString('hex')
const of = (...bytes: number[]): Buffer => Buffer.from(bytes)

/** What a client of RFC 2217 says first: IAC DO and IAC WILL COM_PORT_OPTION */
const ASKING = 'fffd2cfffb2c'

/**
 * A server's answer as the RFC writes it: IAC SB 44, the command and 100 more, what it has with
 * its IACs doubled, IAC SE
 */
const answer = (command: number, ...kept: number[]): Buffer => of(0xff, 0xfa, 44, command + 100, ...kept.flatMap(byte => (byte === 0xff ? [0xff, 0xff] : [byte])), 0xff, 0xf0)

async function until (condition: () => boolean, what: string, timeout = 3000): Promise<void> {
    const end = Date.now() + timeout
    while (!condition()) {
        if (Date.now() > end) {
            throw new Error(`Gave up waiting for ${what}`)
        }
        await new Promise(resolve => setTimeout(resolve, 5))
    }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** How a scripted server answers a command: as asked, with something else, or not at all */
type Say = Buffer | 'asked' | 'nothing'

/**
 * A server as the RFC writes it: it says the option when a client attaches, has the client's
 * WILL, and answers each command with the asked value unless told otherwise for its number.
 * What comes is read with the decoder, which has its own tests, and kept as it was on the wire.
 */
class Scripted {
    private readonly listener: Server
    private socket: Socket | null = null
    private readonly wire: Buffer[] = []
    private lineTimer: ReturnType<typeof setTimeout> | null = null
    /** What came from the client, as the protocol reads it */
    readonly came: string[] = []
    /** What is answered to a command by its number; as asked when not set */
    readonly says = new Map<number, Say>()
    /** Whether IAC WILL COM_PORT_OPTION is said when a client attaches */
    speaks = true
    /** Asked for when not null: the client's first line has to be `TABBY-SHARE <word>` */
    word: string | null = null
    /** Done to the socket when a client attaches */
    onTake: ((socket: Socket) => void) | null = null

    private constructor () {
        this.listener = createServer(socket => this.take(socket))
    }

    static async start (): Promise<Scripted> {
        const server = new Scripted()
        await new Promise<void>(resolve => server.listener.listen(0, '127.0.0.1', resolve))
        return server
    }

    get target (): NetworkSerialTarget {
        const address = this.listener.address()
        if (typeof address === 'string' || !address) {
            throw new Error('The server is not listening')
        }
        return { host: '127.0.0.1', port: address.port }
    }

    /** All that came from the client, as it was on the wire */
    get onTheWire (): Buffer {
        return Buffer.concat(this.wire)
    }

    get ended (): boolean {
        return this.socket?.destroyed ?? true
    }

    /** Says something to the client, as the device would */
    send (data: Buffer): void {
        this.socket?.write(data)
    }

    /** Lets the client go, as a server that stops does */
    end (): void {
        this.socket?.destroy()
    }

    async close (): Promise<void> {
        if (this.lineTimer !== null) {
            clearTimeout(this.lineTimer)
        }
        this.socket?.destroy()
        await new Promise<void>(resolve => this.listener.close(() => resolve()))
    }

    private take (socket: Socket): void {
        this.socket = socket
        socket.setNoDelay(true)
        socket.on('error', () => undefined)
        const decoder = new Rfc2217Decoder({
            data: data => this.came.push(`data ${hex(data)}`),
            command: (command, argument) => this.command(command, argument),
            option: (verb, option) => this.option(verb, option),
        } as Rfc2217Events)
        // with a word, the first line is looked at by itself, before the protocol is read
        let awaitingLine = this.word !== null
        let said = ''
        if (awaitingLine) {
            // a client that says no line is let go, as the server of this app does after a while
            this.lineTimer = setTimeout(() => socket.destroy(), 300)
        }
        socket.on('data', (data: Buffer) => {
            this.wire.push(data)
            if (awaitingLine) {
                said += data.toString('latin1')
                const end = said.indexOf('\n')
                if (end < 0) {
                    return
                }
                const first = said.slice(0, end).trim()
                const rest = Buffer.from(said.slice(end + 1), 'latin1')
                said = ''
                awaitingLine = false
                if (this.lineTimer !== null) {
                    clearTimeout(this.lineTimer)
                    this.lineTimer = null
                }
                if (first !== `${WORD_LINE}${this.word}`) {
                    socket.destroy()
                    return
                }
                decoder.push(rest)
                return
            }
            decoder.push(data)
        })
        if (this.speaks) {
            socket.write(of(0xff, 0xfb, 44))
        }
        if (this.word !== null) {
            socket.write(of(0xff, 0xfa, 44, WORD_WANTED, 0xff, 0xf0))
        }
        this.onTake?.(socket)
    }

    private option (verb: number, option: number): void {
        this.came.push(`option ${verb} ${option}`)
        // the client's WILL is had: IAC DO
        if (verb === 0xfb && option === 44) {
            this.send(of(0xff, 0xfd, 44))
        }
    }

    private command (command: number, argument: Buffer): void {
        this.came.push(`command ${command} ${hex(argument)}`)
        const say = this.says.get(command) ?? 'asked'
        if (say === 'nothing') {
            return
        }
        this.send(say === 'asked' ? answer(command, ...argument) : say)
    }
}

/** The port as the sharing server needs it, in memory */
class Device implements SharedSerialPort {
    settings: SharedPortSettings = { baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flow: 'none' }
    lines: SharedLines = { dtr: true, rts: true, brk: false }
    state: SharedModemState = { cts: false, dsr: false, dcd: false }
    private readonly written: Buffer[] = []

    get deviceInput (): Buffer {
        return Buffer.concat(this.written)
    }

    input (data: Buffer): void {
        this.written.push(data)
    }

    async changeBaudRate (baudRate: number): Promise<void> {
        this.settings.baudRate = baudRate
    }

    async setLines (lines: Partial<SharedLines>): Promise<void> {
        Object.assign(this.lines, lines)
    }

    async modemState (): Promise<SharedModemState> {
        return { ...this.state }
    }

    flush = (): Promise<void> => Promise.resolve()
}

function logged (): { log: string[], events: ShareEvents } {
    const log: string[] = []
    return {
        log,
        events: {
            client: address => log.push(`client ${address ?? 'none'}`),
            turnedAway: () => log.push('turned away'),
            changed: (what, value) => log.push(`changed ${what} ${String(value)}`),
            failed: () => log.push('failed'),
        },
    }
}

interface Opening {
    baudRate?: number
    dataBits?: 5 | 6 | 7 | 8
    parity?: string
    stopBits?: 1 | 1.5 | 2
    xon?: boolean
    xoff?: boolean
    rtscts?: boolean
}

/** Opens the port at the target with the binding's own way, as the library gives it */
function open (target: NetworkSerialTarget, options: Opening = {}, binding: Rfc2217BindingOptions = {}): Promise<Rfc2217Port> {
    return new Rfc2217Binding(binding).open({
        path: `rfc2217://${target.host}:${target.port}`,
        baudRate: options.baudRate ?? 115200,
        dataBits: options.dataBits,
        parity: options.parity,
        stopBits: options.stopBits,
        xon: options.xon,
        xoff: options.xoff,
        rtscts: options.rtscts,
    })
}

/** Reads once, up to `length` bytes */
async function readOne (port: Rfc2217Port, length = 1024): Promise<Buffer> {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await port.read(buffer, 0, length)
    return buffer.subarray(0, bytesRead)
}

/** What the failure of something that had to fail was */
async function errorOf (promise: Promise<unknown>): Promise<Error> {
    const failure = await promise.then(
        () => {
            throw new Error('It did not fail')
        },
        (error: unknown) => error,
    )
    assert.ok(failure instanceof Error, String(failure))
    return failure
}

/** As `errorOf`, for what the port failed with */
async function failureOf (promise: Promise<unknown>): Promise<NetworkPortError> {
    const failure = await errorOf(promise)
    assert.ok(failure instanceof NetworkPortError, String(failure))
    return failure
}

test('opening asks for the port as the library gives it, in the bytes of the wire, and waits for each answer', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    t.after(() => port.close())
    assert.equal(port.speaksRfc2217, true)
    assert.equal(port.isOpen, true)
    assert.equal(port.address, `127.0.0.1:${server.target.port}`)
    assert.equal(port.openOptions.baudRate, 115200)
    assert.deepEqual(port.adjusted, [])
    assert.equal(port.endedBy, null)
    assert.equal(port.wordUnsaid, false)
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')
    // IAC DO and IAC WILL of the option come first, and nothing before them
    assert.equal(hex(server.onTheWire.subarray(0, 6)), ASKING)
    assert.deepEqual(server.came, [
        'option 253 44', // IAC DO COM_PORT_OPTION
        'option 251 44', // IAC WILL COM_PORT_OPTION
        'command 1 0001c200', // SET_BAUDRATE 115200
        'command 2 08', // SET_DATASIZE 8
        'command 3 01', // SET_PARITY none
        'command 4 01', // SET_STOPSIZE 1
        'command 5 01', // SET_CONTROL: no flow control
        'command 5 08', // SET_CONTROL: DTR on
        'command 5 0b', // SET_CONTROL: RTS on
        'command 11 ff', // SET_MODEMSTATE_MASK: told of all the input lines
    ])
})

test('what was asked of the port is asked for as it was given: the rate, the sizes, and the parity', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target, { baudRate: 9600, dataBits: 7, parity: 'even', stopBits: 2, xon: true })
    t.after(() => port.close())
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')
    assert.deepEqual(server.came.slice(2, 7), [
        'command 1 00002580', // 9600
        'command 2 07',
        'command 3 03', // even
        'command 4 02',
        'command 5 02', // XON/XOFF
    ])
})

test('the flow control as the library gives it: hardware with RTS/CTS, XON/XOFF with either switch, none otherwise', async () => {
    const cases: [Opening, string][] = [[{ rtscts: true }, 'command 5 03'], [{ xoff: true }, 'command 5 02'], [{}, 'command 5 01']]
    for (const [options, asked] of cases) {
        const server = await Scripted.start()
        const port = await open(server.target, options)
        await until(() => server.came.length >= 7, 'the settings to be asked for')
        assert.equal(server.came[6], asked, JSON.stringify(options))
        await port.close()
        await server.close()
    }
})

test('what the device says is read as it said it, a 0xFF of it single; what is written goes out with it doubled', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    t.after(() => port.close())

    // a read with nothing to read waits for it
    const reading = readOne(port)
    server.send(of(0x41, 0xff, 0xff, 0x42))
    assert.equal(hex(await reading), '41ff42')

    // more came than was asked for: the rest is kept for the next read
    server.send(of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10))
    assert.equal(hex(await readOne(port, 4)), '01020304')
    assert.equal(hex(await readOne(port)), '05060708090a')

    // what came before it was asked for is kept too
    server.send(of(0x50))
    await sleep(50)
    assert.equal(hex(await readOne(port)), '50')

    // two reads waiting are both answered by what comes
    const first = readOne(port, 2)
    const second = readOne(port, 2)
    server.send(of(0x61, 0x62, 0x63, 0x64))
    assert.equal(hex(await first), '6162')
    assert.equal(hex(await second), '6364')

    // written: a 0xFF doubled on the wire
    server.came.length = 0
    await port.write(of(0x01, 0xff, 0x02))
    await until(() => server.came.includes('data 01ff02'), 'the device to be written')
    assert.ok(hex(server.onTheWire).endsWith('01ffff02'), hex(server.onTheWire))
})

test('what the server kept other than as asked for is noted, and is what the port then has', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.says.set(1, answer(1, 0, 0, 0x25, 0x80)) // 9600, where 115200 was asked
    server.says.set(3, answer(3, 3)) // even, where none was asked
    server.says.set(5, answer(5, 9)) // to every SET_CONTROL: DTR off is the one that names a line
    const port = await open(server.target)
    t.after(() => port.close())
    assert.deepEqual(port.adjusted, [
        { setting: 'baudRate', asked: '115200', kept: '9600' },
        { setting: 'parity', asked: 'none', kept: 'even' },
        { setting: 'dtr', asked: 'on', kept: 'off' },
    ])
    assert.deepEqual(await port.getBaudRate(), { baudRate: 9600 })
    // the line as the server has it is what the next ask goes by
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')
    server.came.length = 0
    server.says.delete(5)
    await port.set({ dtr: true })
    assert.deepEqual(server.came, ['command 5 08'])
})

test('the rate is changed by asking, and the server keeping another is said', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target, {}, { timeouts: { answer: 300 } })
    t.after(() => port.close())
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')

    await port.update({ baudRate: 4800 })
    assert.equal(server.came[server.came.length - 1], 'command 1 000012c0')
    assert.deepEqual(await port.getBaudRate(), { baudRate: 4800 })

    server.says.set(1, answer(1, 0, 1, 0xc2, 0))
    const kept = await failureOf(port.update({ baudRate: 9600 }))
    assert.equal(kept.reason, 'rejected')
    assert.equal(kept.kept, 115200)
    assert.deepEqual(await port.getBaudRate(), { baudRate: 115200 })

    // no answer in time
    server.says.set(1, 'nothing')
    const late = await failureOf(port.update({ baudRate: 9600 }))
    assert.equal(late.reason, 'timeout')
})

test('the lines are set by asking only for what changed; the server keeping another is said', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    t.after(() => port.close())
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')

    // DTR off only: RTS is on and Break is not held, as the port opened
    server.came.length = 0
    await port.set({ brk: false, cts: false, dsr: false, dtr: false, rts: true })
    assert.deepEqual(server.came, ['command 5 09'])

    // two changed: asked for at once, answered each in its turn
    server.came.length = 0
    await port.set({ brk: true, cts: false, dtr: false, rts: false })
    assert.deepEqual(server.came, ['command 5 05', 'command 5 0c'])

    server.came.length = 0
    await port.set({ brk: false, dtr: true, rts: true })
    assert.deepEqual(server.came, ['command 5 06', 'command 5 08', 'command 5 0b'])

    // nothing changed: nothing asked
    server.came.length = 0
    await port.set({ brk: false, dtr: true, rts: true })
    assert.deepEqual(server.came, [])

    // the server keeps DTR on
    server.says.set(5, answer(5, 8))
    const kept = await failureOf(port.set({ dtr: false }))
    assert.equal(kept.reason, 'rejected')
    assert.equal(kept.kept, 'on')
    // so the line is asked for again when it is asked for anew
    server.says.delete(5)
    server.came.length = 0
    await port.set({ dtr: false })
    assert.deepEqual(server.came, ['command 5 09'])
})

test('what the server changed from there is told of, and the port has it', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target, {}, { timeouts: { answer: 300 } })
    t.after(() => port.close())
    const changes: string[] = []
    port.onChanged = what => changes.push(what)

    server.send(answer(1, 0, 0, 0x09, 0x60)) // SERVER_SET_BAUDRATE 2400
    server.send(answer(5, 9)) // DTR off
    server.send(answer(5, 5)) // Break on
    await until(() => changes.length >= 3, 'the changes to be told')
    assert.deepEqual(changes, ['baudRate', 'dtr', 'brk'])
    assert.deepEqual(await port.getBaudRate(), { baudRate: 2400 })

    // the lines as the server has them: an ask from here is only for what differs
    server.came.length = 0
    await port.set({ dtr: false, rts: true, brk: true })
    assert.deepEqual(server.came, [])

    // the input lines: asked for, and told of though not asked
    server.says.set(7, answer(7, 0x90))
    assert.deepEqual(await port.get(), { cts: true, dsr: false, dcd: true })
    assert.equal(server.came.includes('command 7 '), true)
    server.send(answer(7, 0x20)) // DSR alone
    await sleep(50)
    // an ask that is not answered gives the last told
    server.says.set(7, 'nothing')
    assert.deepEqual(await port.get(), { cts: false, dsr: true, dcd: false })
})

test('a server that speaks no RFC 2217 is a plain connection: the data goes as it is, and nothing of the port is set from here', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.speaks = false
    // what the device said before it was known that the server speaks no telnet: a 0xFF in it is one
    server.onTake = socket => socket.write(of(0x41, 0xff, 0x42))
    const port = await open(server.target, {}, { timeouts: { negotiate: 60 } })
    t.after(() => port.close())
    assert.equal(port.speaksRfc2217, false)
    assert.equal(hex(await readOne(port)), '41ff42')
    // and after it is known, what comes is given as it came
    server.send(of(0xff, 0x43, 0xff, 0xff, 0x44))
    assert.equal(hex(await readOne(port)), 'ff43ffff44')

    // asking whether it speaks was all that was ever said of the protocol
    assert.equal(hex(server.onTheWire), ASKING)
    const update = await failureOf(port.update({ baudRate: 4800 }))
    assert.equal(update.reason, 'unsupported')
    const lines = await failureOf(port.set({ dtr: false }))
    assert.equal(lines.reason, 'unsupported')
    assert.deepEqual(await port.get(), { cts: false, dsr: false, dcd: false })
    assert.deepEqual(await port.getBaudRate(), { baudRate: 115200 })
    await port.flush()
    // what is written goes as it is too
    await port.write(of(0xff))
    await until(() => server.onTheWire.length >= 7, 'the byte to be written')
    assert.equal(hex(server.onTheWire), `${ASKING}ff`)
})

test('a server that says it will not have the option is a plain connection at once', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.speaks = false
    server.onTake = socket => socket.write(of(0xff, 0xfc, 44)) // IAC WONT COM_PORT_OPTION
    const began = Date.now()
    const port = await open(server.target, {}, { timeouts: { negotiate: 5000 } })
    t.after(() => port.close())
    assert.equal(port.speaksRfc2217, false)
    assert.ok(Date.now() - began < 2000, 'it waited for the server to be silent')
    // the asking was still heard
    await until(() => server.came.length >= 2, 'the asking to be heard')
    assert.deepEqual(server.came, ['option 253 44', 'option 251 44'])
})

test('a port that nothing listens at is refused; what is no address is said so; the ports of another machine are not listed', async () => {
    const server = await Scripted.start()
    const { target } = server
    await server.close()
    const refused = await failureOf(open(target))
    assert.equal(refused.reason, 'refused')

    const noAddress = await failureOf(new Rfc2217Binding().open({ path: 'COM1', baudRate: 9600 }))
    assert.equal(noAddress.reason, 'host')
    assert.deepEqual(await new Rfc2217Binding().list(), [])
})

test('a server that does not answer the connection in time is said so', async () => {
    // a socket that says nothing of its connecting, as one to a host that is not reached
    class Silent extends Socket {
        connect (): this {
            return this
        }
    }
    const began = Date.now()
    const late = await failureOf(open({ host: '127.0.0.1', port: 1 }, {}, { socket: new Silent(), timeouts: { connect: 150 } }))
    assert.equal(late.reason, 'timeout')
    assert.ok(Date.now() - began >= 140)
})

test('the server letting the client go ends the port: what waits is told, and the library closes it', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    t.after(() => port.close())

    const reading = readOne(port).then(
        () => null,
        (error: NetworkPortError) => error,
    )
    server.end()
    const failure = await reading
    assert.equal(failure?.reason, 'closed')
    // open until the library closes it, as it needs the port open to see the disconnect
    assert.equal(port.isOpen, true)
    assert.equal(port.endedBy?.reason, 'closed')
    const written = await failureOf(port.write(of(1)))
    assert.equal(written.reason, 'closed')
    const read = await failureOf(readOne(port))
    assert.equal(read.reason, 'closed')
    const updated = await failureOf(port.update({ baudRate: 4800 }))
    assert.equal(updated.reason, 'closed')

    await port.close()
    assert.equal(port.isOpen, false)
    // closed for the disconnect: why it ended is kept, for what is said of it as the library tells of the close
    assert.equal(port.endedBy.reason, 'closed', 'the reason it ended is kept after the close')
    // closed from here: a read is let go as canceled, which is no disconnect
    const canceled = await errorOf(readOne(port))
    assert.equal((canceled as { canceled?: boolean }).canceled, true)
})

test('the server letting the client go while nothing is read is seen by the next read', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    t.after(() => port.close())
    server.end()
    await until(() => port.endedBy !== null, 'the end to be seen')
    assert.equal(port.endedBy?.reason, 'closed')
    const read = await failureOf(readOne(port))
    assert.equal(read.reason, 'closed')
})

test('closing from here lets what waits go as canceled, and the server sees the client gone', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target)
    const reading = readOne(port).then(
        () => null,
        (error: Error) => error,
    )
    const updating = port.update({ baudRate: 4800 }).then(
        () => null,
        (error: Error) => error,
    )
    await port.close()
    assert.equal(port.isOpen, false)
    assert.equal(port.endedBy, null)
    assert.equal(((await reading) as { canceled?: boolean }).canceled, true)
    assert.equal(((await updating) as { canceled?: boolean }).canceled, true)
    await until(() => server.ended, 'the server to see the client gone')
    // the socket's own going after the close from here is no end the server made
    await sleep(50)
    assert.equal(port.endedBy, null)
    const canceled = await errorOf(readOne(port))
    assert.equal((canceled as { canceled?: boolean }).canceled, true)
})

test('a setting that is not answered in time fails the opening, and the client is gone', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.says.set(1, 'nothing')
    const late = await failureOf(open(server.target, {}, { timeouts: { answer: 60 } }))
    assert.equal(late.reason, 'timeout')
    await until(() => server.ended, 'the client to be gone')
})

test('with a word: the client says it first when the server asks for it', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.word = 'sesame'
    const port = await open(server.target, {}, { word: 'sesame' })
    t.after(() => port.close())
    assert.equal(port.wordUnsaid, false)
    assert.equal(port.speaksRfc2217, true)
    // the word is the first thing on the wire, the asking for the option after it
    const line = `${WORD_LINE}sesame\r\n`
    const wire = server.onTheWire
    assert.equal(wire.subarray(0, line.length).toString(), line)
    assert.equal(hex(wire.subarray(line.length, line.length + 6)), ASKING)
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')
})

test('with a word: a server that had it and goes later has closed the connection, which is not put down to the word', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.word = 'sesame'
    const port = await open(server.target, {}, { word: 'sesame' })
    t.after(() => port.close())
    await until(() => server.came.includes('command 11 ff'), 'the mask to be set')
    const reading = failureOf(readOne(port))
    server.end()
    const ended = await reading
    assert.equal(ended.reason, 'closed')
    assert.equal(port.endedBy?.reason, 'closed')
})

test('with a word: nothing of the protocol is said before it, though the server offers what is answered first', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    server.word = 'sesame'
    // no-go-ahead offered before the ask for the word: its answer would be due at once
    server.onTake = socket => socket.write(of(0xff, 0xfb, 3))
    const port = await open(server.target, {}, { word: 'sesame' })
    t.after(() => port.close())
    // the word is first; the answer held back comes next, then the asking for the option
    const line = `${WORD_LINE}sesame\r\n`
    const wire = server.onTheWire
    assert.equal(wire.subarray(0, line.length).toString(), line)
    assert.equal(hex(wire.subarray(line.length, line.length + 9)), `fffd03${ASKING}`)
})

test('with a word: a server that does not ask for one is not told it', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const port = await open(server.target, {}, { word: 'sesame', timeouts: { negotiate: 60 } })
    t.after(() => port.close())
    assert.equal(port.wordUnsaid, true)
    assert.equal(port.speaksRfc2217, true)
    assert.equal(hex(server.onTheWire.subarray(0, 6)), ASKING)
    assert.equal(server.onTheWire.includes('TABBY-SHARE'), false)
})

test('with a word: a server asking and getting another turns the client away; one asking a client without is not waited for', async t => {
    const wrong = await Scripted.start()
    wrong.word = 'sesame'
    t.after(() => wrong.close())
    const turned = await failureOf(open(wrong.target, {}, { word: 'please' }))
    assert.equal(turned.reason, 'word')

    const asking = await Scripted.start()
    asking.word = 'sesame'
    t.after(() => asking.close())
    const none = await failureOf(open(asking.target, {}, { timeouts: { answer: 5000 } }))
    assert.equal(none.reason, 'word', 'the server said it asks for a word, and none was given')
})

test('against the sharing server of this app over a real connection: the port is set, the data goes both ways, and what changes on either side reaches the other', async t => {
    const device = new Device()
    const { log, events } = logged()
    const share = new SerialShareServer(device, events)
    const address = await share.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => share.stop())
    const port = await open(address, { baudRate: 9600 })
    t.after(() => port.close())
    assert.equal(port.speaksRfc2217, true)
    assert.deepEqual(port.adjusted, [])
    assert.equal(device.settings.baudRate, 9600)
    await until(() => log.length > 0, 'the client to be had')

    // typed here reaches the device
    await port.write(of(0x41, 0xff, 0x42))
    await until(() => device.deviceInput.length >= 3, 'the device to be written')
    assert.equal(hex(device.deviceInput), '41ff42')
    // the device is read here
    const reading = readOne(port)
    share.deviceOutput(of(0x43, 0xff, 0x44))
    assert.equal(hex(await reading), '43ff44')

    // the rate set here
    await port.update({ baudRate: 4800 })
    assert.equal(device.settings.baudRate, 4800)
    assert.equal(log.includes('changed baudRate 4800'), true)
    // the rate set there
    const changes: string[] = []
    port.onChanged = what => changes.push(what)
    device.settings.baudRate = 2400
    share.settingsChanged()
    await until(() => changes.length > 0, 'the rate to be told')
    assert.deepEqual(changes, ['baudRate'])
    assert.deepEqual(await port.getBaudRate(), { baudRate: 2400 })

    // the lines set here
    await port.set({ dtr: false, rts: false })
    assert.deepEqual(device.lines, { dtr: false, rts: false, brk: false })
    // the lines set there
    Object.assign(device.lines, { dtr: true })
    share.linesChanged()
    await until(() => changes.includes('dtr'), 'the line to be told')
    // so that an ask from here is for what differs only
    await port.set({ dtr: false, rts: false })
    assert.deepEqual(device.lines, { dtr: false, rts: false, brk: false })

    // the input lines
    device.state = { cts: true, dsr: false, dcd: true }
    assert.deepEqual(await port.get(), { cts: true, dsr: false, dcd: true })
})

test('with a word on both sides: the client with it is served, one with another is turned away, and one without is not let in', async t => {
    const device = new Device()
    const { log, events } = logged()
    const share = new SerialShareServer(device, events)
    const address = await share.listen({ host: '127.0.0.1', port: 0, word: 'open' })
    t.after(() => share.stop())

    const turned = await failureOf(open(address, {}, { word: 'please' }))
    assert.equal(turned.reason, 'word')
    const none = await failureOf(open(address))
    assert.equal(none.reason, 'word')
    // the one with another word was turned away; the one without went as soon as it saw the ask
    assert.deepEqual(log, ['turned away'])
    assert.equal(device.deviceInput.length, 0)
    // the server saw it go
    await until(() => !share.busy, 'the server to be free')

    const port = await open(address, {}, { word: 'open' })
    t.after(() => port.close())
    await port.write(of(0x7f))
    await until(() => device.deviceInput.length > 0, 'the device to be written')
    assert.equal(hex(device.deviceInput), '7f')
})

test('through the serial port library itself: the stream opens, reads, writes, changes the rate and the lines, and sees the server go', async t => {
    const server = await Scripted.start()
    t.after(() => server.close())
    const serial = new SerialPortStream({
        binding: new Rfc2217Binding(),
        path: `rfc2217://127.0.0.1:${server.target.port}`,
        baudRate: 115200,
        autoOpen: false,
    })
    // an error of the stream that nobody takes would end the process
    serial.on('error', () => undefined)
    const opened = new Promise<void>((resolve, reject) => {
        serial.once('open', () => resolve())
        serial.once('error', reject)
    })
    serial.open()
    await opened
    try {
        assert.equal(serial.isOpen, true)
        assert.equal(serial.path, `rfc2217://127.0.0.1:${server.target.port}`)

        const reading = new Promise<Buffer | null>(resolve => serial.once('readable', () => resolve(serial.read())))
        server.send(of(0x41, 0xff, 0xff, 0x42))
        assert.equal(hex((await reading)!), '41ff42')

        serial.write(of(0x31, 0xff, 0x32))
        await until(() => server.came.includes('data 31ff32'), 'the device to be written')

        const done = (ask: (callback: (error: Error | null | undefined) => void) => void): Promise<void> => new Promise<void>((resolve, reject) => {
            ask(error => (error ? reject(error) : resolve()))
        })
        await done(callback => serial.update({ baudRate: 4800 }, callback))
        assert.equal(server.came[server.came.length - 1], 'command 1 000012c0')

        // the server keeps the rate: the stream is told in the callback, and stays open
        server.says.set(1, answer(1, 0, 1, 0xc2, 0))
        const kept = await new Promise<Error | null | undefined>(resolve => serial.update({ baudRate: 9600 }, resolve))
        assert.match(String(kept), /kept the baud rate at 115200/)
        assert.equal(serial.isOpen, true)

        server.came.length = 0
        await done(callback => serial.set({ dtr: false, rts: true, brk: false, cts: false }, callback))
        assert.deepEqual(server.came, ['command 5 09'])

        // the server goes: the stream closes, and says why
        const closed = new Promise<Error | null | undefined>(resolve => serial.once('close', error => resolve(error)))
        server.end()
        const gone = await closed
        assert.equal((gone as { disconnected?: boolean }).disconnected, true)
        assert.match(String(gone?.message), /closed the connection/)
        assert.equal(serial.isOpen, false)
    } finally {
        await new Promise<void>(resolve => (serial.isOpen ? serial.close(() => resolve()) : resolve()))
    }
})
