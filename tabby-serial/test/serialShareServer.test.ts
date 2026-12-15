import assert from 'node:assert/strict'
import { Socket } from 'net'
import { test } from 'node:test'

import { Rfc2217Decoder, Rfc2217Events, WORD_LINE, encodeCommand } from '../src/net/rfc2217'
import {
    ShareAddress, ShareEvents, ShareFailure, SharedLines, SharedModemState, SharedPortSettings, SharedSerialPort,
    SerialShareServer,
} from '../src/net/serialShareServer'

const hex = (data: Buffer): string => data.toString('hex')
const of = (...bytes: number[]): Buffer => Buffer.from(bytes)
/** SET_MODEMSTATE_MASK or SET_LINESTATE_MASK with a mask of all bits, whose IAC is doubled on the wire */
const maskOf = (command: number): Buffer => encodeCommand(command, of(0xff))
const nothing: ShareEvents = {
    client: () => undefined,
    turnedAway: () => undefined,
    changed: () => undefined,
    failed: () => undefined,
}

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

/** What the server said of a failure, shortly */
function saidOf (failure: ShareFailure): string {
    switch (failure.what) {
        case 'baudRate': return `baudRate ${failure.requested} ${String(failure.error)}`
        case 'lines': return `lines ${JSON.stringify(failure.requested)} ${String(failure.error)}`
        case 'setting': return `setting ${failure.setting} ${failure.requested}`
        default: return failure.what
    }
}

/** The server's events, written to a list */
function logged (): { log: string[], events: ShareEvents } {
    const log: string[] = []
    return {
        log,
        events: {
            client: address => log.push(`client ${address ?? 'none'}`),
            turnedAway: (address, why) => log.push(`turned away ${why} ${address.split(':')[0]}`),
            changed: (what, value) => log.push(`changed ${what} ${String(value)}`),
            failed: failure => log.push(`failed ${saidOf(failure)}`),
        },
    }
}

/** The port as the session of it gives it, in memory */
class FakePort implements SharedSerialPort {
    settings: SharedPortSettings = { baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flow: 'none' }
    lines: SharedLines = { dtr: true, rts: true, brk: false }
    state: SharedModemState = { cts: false, dsr: false, dcd: false }
    /** What was written to the device */
    private readonly written: Buffer[] = []
    /** What was done to the port */
    readonly calls: string[] = []
    /** How long a change of the rate takes */
    rateDelay = 0
    refuseRate = false
    refuseLines = false
    noModemState = false
    /** Called once the rate was changed, as the session would tell the server of it */
    afterRateChanged: (() => void) | null = null

    /** What was written to the device, in one piece */
    get deviceInput (): Buffer {
        return Buffer.concat(this.written)
    }

    input (data: Buffer): void {
        this.written.push(data)
    }

    async changeBaudRate (baudRate: number): Promise<void> {
        this.calls.push(`rate ${baudRate}`)
        if (this.rateDelay) {
            await sleep(this.rateDelay)
        }
        if (this.refuseRate) {
            throw new Error('the port cannot')
        }
        this.settings.baudRate = baudRate
        this.afterRateChanged?.()
    }

    async setLines (lines: Partial<SharedLines>): Promise<void> {
        this.calls.push(`lines ${JSON.stringify(lines)}`)
        if (this.refuseLines) {
            throw new Error('the port cannot')
        }
        Object.assign(this.lines, lines)
    }

    async modemState (): Promise<SharedModemState> {
        if (this.noModemState) {
            throw new Error('no lines to ask')
        }
        return { ...this.state }
    }

    async flush (): Promise<void> {
        this.calls.push('flush')
    }
}

/** IAC WILL and IAC DO of the option, and of no-go-ahead: what a client of RFC 2217 says */
const NEGOTIATION = ['fffb2c', 'fffd2c', 'fffb03', 'fffd03']

/**
 * A client as the RFC writes it: what it says is given in the bytes of the wire, and what it is
 * told is read with the decoder, which has its own tests.
 */
class Scripted {
    private readonly socket = new Socket()
    /** What the device said, as the client reads it */
    readonly data: Buffer[] = []
    /** The protocol's events and the data, in the order they came */
    readonly events: string[] = []
    ended = false
    private readonly wire: Buffer[] = []

    private constructor () {
        this.socket.setNoDelay(true)
        const decoder = new Rfc2217Decoder({
            data: data => {
                this.data.push(data)
                this.events.push(`data ${hex(data)}`)
            },
            command: (command, argument) => this.events.push(`command ${command} ${hex(argument)}`),
            option: (verb, option) => this.events.push(`option ${verb} ${option}`),
        } as Rfc2217Events)
        this.socket.on('data', (data: Buffer) => {
            this.wire.push(data)
            decoder.push(data)
        })
        // what the server does when it lets the client go is not an error of the client's
        this.socket.on('error', () => undefined)
        this.socket.on('close', () => {
            this.ended = true
        })
    }

    static open (address: ShareAddress): Promise<Scripted> {
        const client = new Scripted()
        return new Promise((resolve, reject) => {
            client.socket.once('connect', () => resolve(client))
            client.socket.once('error', reject)
            client.socket.connect(address.port, address.host)
        })
    }

    /** Says bytes, given as they are on the wire */
    say (...pieces: string[]): void {
        for (const bytes of pieces) {
            this.socket.write(Buffer.from(bytes, 'hex'))
        }
    }

    /** Says bytes */
    send (data: Buffer): void {
        this.socket.write(data)
    }

    /** Says text, to the device or as the word */
    type (text: string): void {
        this.socket.write(text)
    }

    /** Says bytes, and waits for what the server answers with, which must be all that comes */
    async ask (bytes: string, ...answered: string[]): Promise<void> {
        const before = this.events.length
        this.say(bytes)
        await until(() => this.events.length >= before + answered.length, `the answer ${answered.join(', ')}`)
        assert.deepEqual(this.events.slice(before), answered)
    }

    /** Says what a client of RFC 2217 says, and waits until the server has had all of it */
    async negotiate (): Promise<void> {
        this.say(...NEGOTIATION)
        await until(() => this.events.includes('option 253 44') && this.events.includes('option 253 3'), 'the negotiation to be answered')
    }

    /** Stops reading, as a client that went away without closing would */
    pause (): void {
        this.socket.pause()
    }

    /** Reads again, and so sees what came to the socket meanwhile */
    resume (): void {
        this.socket.resume()
    }

    /** The port the client is at */
    get port (): number {
        return this.socket.localPort ?? 0
    }

    /** All that came, as it was on the wire */
    get onTheWire (): string {
        return hex(Buffer.concat(this.wire))
    }

    /** What the device said, as it is read */
    get deviceData (): string {
        return hex(Buffer.concat(this.data))
    }

    /** How much of what the device said was read */
    get deviceLength (): number {
        return this.data.reduce((sum, piece) => sum + piece.length, 0)
    }

    end (): void {
        this.socket.destroy()
    }
}

async function started (port: SharedSerialPort, events: ShareEvents, word?: string): Promise<{ server: SerialShareServer, address: ShareAddress }> {
    const server = new SerialShareServer(port, events)
    const address = await server.listen({ host: '127.0.0.1', port: 0, word })
    return { server, address }
}

test('the server listens where it is asked to, on a port of its own when 0 is asked for, and says what it is willing to do', async t => {
    const { server, address } = await started(new FakePort(), nothing)
    t.after(() => server.stop())
    assert.equal(address.host, '127.0.0.1')
    assert.ok(address.port > 0)
    assert.equal(server.listening, true)
    assert.deepEqual(server.address, address)
    assert.equal(server.clientAddress, null)

    const client = await Scripted.open(address)
    t.after(() => client.end())
    await until(() => client.events.length >= 2, 'the server to speak')
    // IAC WILL COM-PORT-OPTION, IAC WILL SUPPRESS-GO-AHEAD
    assert.equal(client.onTheWire, 'fffb2cfffb03')
    assert.deepEqual(client.events, ['option 251 44', 'option 251 3'])
    assert.equal(server.clientAddress, `127.0.0.1:${client.port}`)
})

test('a client that says nothing of the protocol is a pipe: what it writes goes to the device, and what the device says goes to it', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await until(() => log.length > 0, 'the client to be had')
    // taken before the client ends: a socket that ended has no port
    const had = log[0]
    assert.equal(had, `client 127.0.0.1:${client.port}`)

    client.type('AT\r\n')
    await until(() => port.deviceInput.length > 0, 'the device to be written')
    assert.equal(hex(port.deviceInput), '41540d0a')

    server.deviceOutput(Buffer.from('OK\r\n'))
    await until(() => client.deviceData.length > 0, 'the device to be read')
    assert.equal(client.deviceData, '4f4b0d0a')
    // the negotiation is all of the protocol that is on the wire
    assert.ok(client.onTheWire.startsWith('fffb2cfffb034f4b0d0a'), client.onTheWire)

    // an IAC of the device is doubled on the wire, and single at the client
    server.deviceOutput(Buffer.from([0xff, 0x41, 0xff, 0xff]))
    await until(() => client.deviceLength >= 8, 'the IACs to come')
    assert.equal(client.deviceData, '4f4b0d0aff41ffff')
    assert.ok(client.onTheWire.endsWith('ffff41ffffffff'), client.onTheWire)

    // and one of the client's is single at the device
    client.say('01ffff02')
    await until(() => port.deviceInput.length >= 7, 'the IAC to reach the device')
    assert.equal(hex(port.deviceInput), '41540d0a01ff02')

    client.end()
    await until(() => log.length > 1, 'the client to be let go')
    assert.deepEqual(log, [had, 'client none'])
    assert.equal(server.clientAddress, null)

    // what the device says with no client is not kept for the next one
    server.deviceOutput(Buffer.from('late'))
    const next = await Scripted.open(address)
    t.after(() => next.end())
    await until(() => log.length > 2, 'the next client to be had')
    await sleep(50)
    assert.deepEqual(next.events, ['option 251 44', 'option 251 3'])
})

test('what the client asks of the port is done to it, and each ask is answered with what the port then has', async t => {
    const port = new FakePort()
    port.state = { cts: true, dsr: false, dcd: true }
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())

    await client.negotiate()
    // the server has the client's commands and its going without go-aheads; its lines are told
    assert.deepEqual(client.events.slice(0, 2), ['option 251 44', 'option 251 3'])
    assert.equal(client.events[2], 'option 253 44')
    assert.deepEqual(client.events.slice(2, 5).sort(), ['command 107 90', 'option 253 3', 'option 253 44'])
    await client.ask('fffb00', 'option 254 0') // WILL BINARY: the server has it not, and says DONT
    assert.deepEqual(log, [`client 127.0.0.1:${client.port}`])

    // SET_BAUDRATE 9600 is answered SERVER_SET_BAUDRATE with the rate
    await client.ask('fffa2c0100002580fff0', 'command 101 00002580')
    assert.equal(port.settings.baudRate, 9600)
    assert.deepEqual(port.calls, ['rate 9600'])
    assert.deepEqual(log.slice(1), ['changed baudRate 9600'])
    // the same rate again is only answered, and 0 asks for the rate there is
    await client.ask('fffa2c0100002580fff0', 'command 101 00002580')
    await client.ask('fffa2c0100000000fff0', 'command 101 00002580')
    assert.deepEqual(port.calls, ['rate 9600'])
    assert.equal(log.length, 2)

    // SET_DATASIZE 8 is what the port has
    await client.ask('fffa2c0208fff0', 'command 102 08')
    // what cannot be changed on an open port is answered with what the port has, and told of
    await client.ask('fffa2c0207fff0', 'command 102 08')
    await client.ask('fffa2c0303fff0', 'command 103 01')
    await client.ask('fffa2c0402fff0', 'command 104 01')
    await client.ask('fffa2c0403fff0', 'command 104 01')
    await client.ask('fffa2c0503fff0', 'command 105 01')
    await client.ask('fffa2c0502fff0', 'command 105 01')
    assert.deepEqual(log.slice(2), [
        'failed setting dataBits 7',
        'failed setting parity 3',
        'failed setting stopBits 2',
        'failed setting stopBits 3',
        'failed setting flow 3',
        'failed setting flow 2',
    ])
    // what the port has is answered without a word
    await client.ask('fffa2c0301fff0', 'command 103 01')
    await client.ask('fffa2c0401fff0', 'command 104 01')
    await client.ask('fffa2c0501fff0', 'command 105 01')
    assert.equal(log.length, 8)

    // a request is answered with the number of the state there is
    await client.ask('fffa2c0500fff0', 'command 105 01') // the flow control
    await client.ask('fffa2c050dfff0', 'command 105 0e') // the inbound flow control
    await client.ask('fffa2c0504fff0', 'command 105 06') // Break
    await client.ask('fffa2c0507fff0', 'command 105 08') // DTR
    await client.ask('fffa2c050afff0', 'command 105 0b') // RTS

    // what the server knows nothing of is not answered, and a mask of the line state is not either
    const before = client.events.length
    client.say('fffa2c6300fff0', 'fffa2c004142fff0')
    client.send(maskOf(10))
    await sleep(50)
    assert.equal(client.events.length, before)
    assert.equal(log.length, 8)
})

test('the lines the client sets are set on the port, and the lines set here are told to the client', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    log.length = 0

    await client.ask('fffa2c0509fff0', 'command 105 09') // DTR off
    assert.deepEqual(port.lines, { dtr: false, rts: true, brk: false })
    await client.ask('fffa2c050cfff0', 'command 105 0c') // RTS off
    await client.ask('fffa2c0505fff0', 'command 105 05') // Break on
    assert.deepEqual(port.lines, { dtr: false, rts: false, brk: true })
    await client.ask('fffa2c0506fff0', 'command 105 06') // Break off
    assert.deepEqual(port.calls, ['lines {"dtr":false}', 'lines {"rts":false}', 'lines {"brk":true}', 'lines {"brk":false}'])
    assert.deepEqual(log, ['changed dtr false', 'changed rts false', 'changed break true', 'changed break false'])

    // set here meanwhile: told, as what the port has
    Object.assign(port.lines, { dtr: true, rts: true })
    server.linesChanged()
    await until(() => client.events.includes('command 105 0b'), 'the lines to be told')
    assert.deepEqual(client.events.slice(-2), ['command 105 08', 'command 105 0b'])
    // and a request after that is answered with what the port has
    await client.ask('fffa2c0507fff0', 'command 105 08')

    // nothing set here: nothing told
    server.linesChanged()
    const before = client.events.length
    await sleep(50)
    assert.equal(client.events.length, before)
})

test('the rate set here is told to the client, and the rate the client set itself is not told back', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    // told of before a client is there: the client is not told of it when it comes
    port.settings.baudRate = 4800
    server.settingsChanged()
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    assert.equal(client.events.some(item => item.startsWith('command 101')), false)

    port.settings.baudRate = 2400
    server.settingsChanged()
    await until(() => client.events.includes('command 101 00000960'), 'the rate to be told')
    assert.deepEqual(client.events.slice(-1), ['command 101 00000960'])

    // the session tells of the rate the client set, as it tells of one set here
    port.afterRateChanged = () => server.settingsChanged()
    await client.ask('fffa2c010001a000fff0', 'command 101 0001a000')
    assert.equal(port.settings.baudRate, 0x1a000)
    assert.deepEqual(log.slice(1), ['changed baudRate 106496'])
})

test('what the port cannot do is told, and the answer says what the port has', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    log.length = 0

    port.refuseRate = true
    await client.ask('fffa2c01000004d2fff0', 'command 101 0001c200') // 1234 asked for; 115200 had
    assert.deepEqual(log, ['failed baudRate 1234 Error: the port cannot'])
    assert.equal(port.settings.baudRate, 115200)

    port.refuseLines = true
    await client.ask('fffa2c0509fff0', 'command 105 08') // DTR off asked for; on, as it is
    assert.deepEqual(log[1], 'failed lines {"dtr":false} Error: the port cannot')
    assert.deepEqual(port.lines, { dtr: true, rts: true, brk: false })
    assert.equal(log.length, 2)
})

test('the input lines of the port: asked for, and told of when they change as far as the mask lets', async t => {
    const port = new FakePort()
    const { events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    const told = (): string[] => client.events.filter(item => item.startsWith('command 107'))
    assert.deepEqual(told(), ['command 107 00'])

    // a change is told at the next look at the port, with the bits of what changed
    port.state = { cts: true, dsr: false, dcd: true }
    await until(() => told().length > 1, 'the change to be told')
    assert.deepEqual(told().slice(-1), ['command 107 99'])
    // nothing changed: nothing told
    await sleep(300)
    assert.equal(told().length, 2)

    // asked for: told as it is
    await client.ask('fffa2c07fff0', 'command 107 90')

    // the mask lets only CTS through; it is not answered, so a moment is given for it
    client.say('fffa2c0b10fff0')
    await sleep(100)
    port.state = { cts: true, dsr: true, dcd: true }
    await sleep(350)
    assert.equal(told().length, 3)
    port.state = { cts: false, dsr: true, dcd: true }
    await until(() => told().length > 3, 'CTS to be told')
    assert.deepEqual(told().slice(-1), ['command 107 a1'])

    // a mask with an IAC in it comes doubled, and lets all through again
    client.send(maskOf(11))
    await sleep(100)
    port.state = { cts: false, dsr: false, dcd: true }
    await until(() => told().length > 4, 'DSR to be told')
    assert.deepEqual(told().slice(-1), ['command 107 82'])
})

test('a port without lines to ask tells nothing of them, and goes on', async t => {
    const port = new FakePort()
    port.noModemState = true
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    client.say('fffa2c07fff0')
    await sleep(350)
    assert.equal(client.events.some(item => item.startsWith('command 107')), false)
    assert.deepEqual(log, [`client 127.0.0.1:${client.port}`])
    assert.equal(client.ended, false)
})

test('a client that asks for the data to be held gets it once it says to go on, the answer first', async t => {
    const port = new FakePort()
    const { server, address } = await started(port, nothing)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()

    await client.ask('fffa2c08fff0', 'command 108 ') // FLOWCONTROL_SUSPEND
    server.deviceOutput(Buffer.from('held'))
    await sleep(50)
    assert.equal(client.deviceData, '')

    const before = client.events.length
    client.say('fffa2c09fff0') // FLOWCONTROL_RESUME
    await until(() => client.deviceLength >= 4, 'the held data')
    assert.deepEqual(client.events.slice(before), ['command 109 ', 'data 68656c64'])
})

test('data held for a client past a mebibyte loses its oldest', async t => {
    const port = new FakePort()
    const { server, address } = await started(port, nothing)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()
    await client.ask('fffa2c08fff0', 'command 108 ')

    const size = 512 * 1024
    for (const fill of [1, 2, 3]) {
        server.deviceOutput(Buffer.alloc(size, fill))
    }
    await sleep(50)
    assert.equal(client.deviceLength, 0)
    client.say('fffa2c09fff0')
    await until(() => client.deviceLength >= 2 * size, 'the held data')
    const data = Buffer.concat(client.data)
    assert.equal(data.length, 2 * size)
    assert.equal(data[0], 2)
    assert.equal(data[size - 1], 2)
    assert.equal(data[size], 3)
})

test('a purge of what was received throws it away; one of what is to be sent does nothing, as all was sent', async t => {
    const port = new FakePort()
    const { server, address } = await started(port, nothing)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()

    await client.ask('fffa2c0c01fff0', 'command 112 01') // the buffer of what was received
    assert.deepEqual(port.calls, ['flush'])
    await client.ask('fffa2c0c02fff0', 'command 112 02') // the buffer of what is to be sent
    assert.deepEqual(port.calls, ['flush'])
    await client.ask('fffa2c0c03fff0', 'command 112 03')
    assert.deepEqual(port.calls, ['flush', 'flush'])
})

test('the commands of a client are dealt with one at a time, in the order they came', async t => {
    const port = new FakePort()
    port.rateDelay = 40
    const { server, address } = await started(port, nothing)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await client.negotiate()

    await client.ask('fffa2c0100002580fff0fffa2c01000012c0fff0', 'command 101 00002580', 'command 101 000012c0')
    assert.deepEqual(port.calls, ['rate 9600', 'rate 4800'])
    assert.equal(port.settings.baudRate, 4800)
})

test('one client at a time: a second is turned away at once, and one is served once the first is gone', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const first = await Scripted.open(address)
    t.after(() => first.end())
    await until(() => log.length > 0, 'the first client to be had')
    assert.equal(server.clientAddress, `127.0.0.1:${first.port}`)

    const second = await Scripted.open(address)
    t.after(() => second.end())
    await until(() => second.ended, 'the second client to be let go')
    assert.deepEqual(log.slice(1), ['turned away busy 127.0.0.1'])
    assert.equal(server.clientAddress, `127.0.0.1:${first.port}`)

    // the first is served as before
    first.type('still here')
    await until(() => port.deviceInput.length > 0, 'the device to be written')
    assert.equal(port.deviceInput.toString(), 'still here')

    first.end()
    await until(() => log.includes('client none'), 'the first client to be let go')
    const third = await Scripted.open(address)
    t.after(() => third.end())
    await until(() => log.includes(`client 127.0.0.1:${third.port}`), 'the third client to be had')
    assert.equal(server.clientAddress, `127.0.0.1:${third.port}`)
})

test('a client that stops reading is let go', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await until(() => log.length > 0, 'the client to be had')
    client.pause()

    // more than the server keeps for a client, far more than the connection holds unread
    const chunk = Buffer.alloc(256 * 1024, 0x41)
    for (let at = 0; at < 200 && !log.includes('failed slow'); at++) {
        server.deviceOutput(chunk)
        await sleep(5)
    }
    assert.deepEqual(log.slice(1), ['failed slow', 'client none'])
    assert.equal(server.clientAddress, null)
    // the server closed it; a socket that stopped reading sees that once it reads again
    client.resume()
    await until(() => client.ended, 'the client that stopped reading to see the end')
})

test('with a word: the server says it wants one, and lets in the client that says it first', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events, 'sesame')
    t.after(() => server.stop())
    const client = await Scripted.open(address)
    t.after(() => client.end())
    await until(() => client.events.length >= 3, 'the server to speak')
    assert.deepEqual(client.events, ['option 251 44', 'option 251 3', 'command 201 '])
    assert.equal(server.clientAddress, null)

    // the word, and the negotiation after it, in one piece
    client.type(`${WORD_LINE}sesame\r\n`)
    client.say(...NEGOTIATION)
    await until(() => client.events.includes('option 253 3'), 'the negotiation to be answered')
    assert.deepEqual(log, [`client 127.0.0.1:${client.port}`])
    client.type('open sesame')
    await until(() => port.deviceInput.length > 0, 'the device to be written')
    assert.equal(port.deviceInput.toString(), 'open sesame')
})

test('with a word: a client that says another, or the word without its line, is let go without a byte reaching the device', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events, 'sesame')
    t.after(() => server.stop())

    for (const said of [`${WORD_LINE}Please\r\n`, 'sesame\r\n', 'AT\r\n']) {
        const client = await Scripted.open(address)
        t.after(() => client.end())
        await until(() => client.onTheWire.length >= 22, 'the server to speak')
        client.type(said)
        await until(() => client.ended, `the client that said ${JSON.stringify(said)} to be let go`)
        assert.equal(log[log.length - 1], 'turned away word 127.0.0.1')
    }
    assert.equal(log.length, 3)
    assert.equal(port.deviceInput.length, 0)
    assert.equal(server.clientAddress, null)
})

test('with a word: a client that says no line is let go after a while, and the next one is served', { timeout: 20000 }, async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events, 'sesame')
    t.after(() => server.stop())
    const silent = await Scripted.open(address)
    t.after(() => silent.end())
    await until(() => silent.onTheWire.length >= 22, 'the server to speak')
    // the negotiation of a client that knows nothing of the word: no line in it
    silent.say('fffb2c', 'fffd2c', 'fffb03', 'fffd03')
    await until(() => silent.ended, 'the client to be let go', 8000)
    assert.deepEqual(log, ['turned away word 127.0.0.1'])

    const client = await Scripted.open(address)
    t.after(() => client.end())
    client.type(`${WORD_LINE}sesame\r\n`)
    await until(() => log.includes(`client 127.0.0.1:${client.port}`), 'the client to be had')
    assert.equal(server.clientAddress, `127.0.0.1:${client.port}`)
    assert.equal(port.deviceInput.length, 0)
})

test('with a word: a client that goes before saying anything is turned away in what is said, at once', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events, 'sesame')
    t.after(() => server.stop())
    const gone = await Scripted.open(address)
    t.after(() => gone.end())
    await until(() => gone.onTheWire.length >= 22, 'the server to speak')
    gone.end()
    await until(() => log.length > 0, 'the going of the client to be told of')
    assert.deepEqual(log, ['turned away word 127.0.0.1'])
    assert.equal(server.clientAddress, null)
})

test('with a word: a client still to say it, when the sharing stops, is let go without being said to have been turned away', async t => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events, 'sesame')
    const waiting = await Scripted.open(address)
    t.after(() => waiting.end())
    await until(() => waiting.onTheWire.length >= 22, 'the server to speak')
    await server.stop()
    await until(() => waiting.ended, 'the client to be let go')
    assert.deepEqual(log, [])
})

test('stop lets the client go and frees the port', async () => {
    const port = new FakePort()
    const { log, events } = logged()
    const { server, address } = await started(port, events)
    try {
        const client = await Scripted.open(address)
        await until(() => log.length > 0, 'the client to be had')
        const clientPort = client.port
        await server.stop()
        assert.equal(server.listening, false)
        assert.equal(server.address, null)
        assert.equal(server.clientAddress, null)
        await until(() => client.ended, 'the client to be let go')
        assert.deepEqual(log, [`client 127.0.0.1:${clientPort}`, 'client none'])

        // the port is free: another server takes it
        const again = new SerialShareServer(port, nothing)
        await again.listen({ host: '127.0.0.1', port: address.port })
        assert.deepEqual(again.address, address)
        await again.stop()
    } finally {
        await server.stop()
    }
})

test('a port that is taken is said so when the server is asked to listen on it', async t => {
    const port = new FakePort()
    const first = new SerialShareServer(port, nothing)
    const address = await first.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => first.stop())
    const second = new SerialShareServer(port, nothing)
    await assert.rejects(second.listen({ host: '127.0.0.1', port: address.port }), (error: Error & { code?: string }) => error.code === 'EADDRINUSE')
    assert.equal(second.listening, false)
    assert.equal(second.address, null)
    // and nothing keeps it from listening on another
    const other = await second.listen({ host: '127.0.0.1', port: 0 })
    assert.notEqual(other.port, address.port)
    await second.stop()
})
