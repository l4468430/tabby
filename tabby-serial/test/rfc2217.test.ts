import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    COM_PORT_OPTION, Command, Control, DONT, IAC, ModemState, Parity, SB, SE, StopSize, SUPPRESS_GO_AHEAD, WILL,
    Rfc2217Decoder, Rfc2217Events, answerOf, decodeBaudrate, encodeBaudrate, encodeCommand, encodeOption, escapeIac,
    parityName, parityNumber, stopSizeNumber, stopSizeValue,
} from '../src/net/rfc2217'

const hex = (buffer: Buffer): string => buffer.toString('hex')
const of = (...bytes: number[]): Buffer => Buffer.from(bytes)

/** What a decoder gave, in the order it gave it */
function read (chunks: Buffer[]) {
    const given: string[] = []
    const decoder = new Rfc2217Decoder({
        data: data => given.push(`data ${hex(data)}`),
        command: (command, argument) => given.push(`command ${command} ${hex(argument)}`),
        option: (verb, option) => given.push(`option ${verb} ${option}`),
    } as Rfc2217Events)
    for (const chunk of chunks) {
        if (chunk.length) {
            decoder.push(chunk)
        }
    }
    return given
}

/** What was given with the data that came in pieces put together, so that where a piece began does not matter */
function joined (given: string[]): string[] {
    const out: string[] = []
    for (const item of given) {
        if (item.startsWith('data ') && out.length > 0 && out[out.length - 1].startsWith('data ')) {
            out[out.length - 1] += item.slice(5)
        } else {
            out.push(item)
        }
    }
    return out
}

test('an IAC in data is doubled on the wire and single again when read', () => {
    assert.equal(hex(escapeIac(of(0x01, IAC, 0x02))), '01ffff02')
    assert.equal(hex(escapeIac(of(IAC, IAC))), 'ffffffff')
    const plain = of(0x41, 0x42)
    assert.equal(escapeIac(plain), plain, 'nothing is copied when there is no IAC')
    assert.deepEqual(read([of(0x01, IAC, IAC, 0x02)]), ['data 01ff02'])
})

test('a command goes as IAC SB 44 command argument IAC SE, with the IACs of its argument doubled', () => {
    assert.equal(hex(encodeCommand(Command.setBaudrate, encodeBaudrate(115200))), 'fffa2c010001c200fff0')
    assert.equal(hex(encodeCommand(Command.setControl, of(Control.dtrOn))), 'fffa2c0508fff0')
    assert.equal(hex(encodeCommand(Command.signature, of(0x41, IAC, 0x42))), 'fffa2c0041ffff42fff0')
    assert.equal(hex(encodeOption(WILL, COM_PORT_OPTION)), 'fffb2c')
    assert.equal(answerOf(Command.setBaudrate), 101)
})

test('the baud rate is four bytes with the greatest first, and 0 asks for the one there is', () => {
    assert.equal(hex(encodeBaudrate(0)), '00000000')
    assert.equal(hex(encodeBaudrate(9600)), '00002580')
    assert.equal(decodeBaudrate(encodeBaudrate(2000000)), 2000000)
    assert.equal(decodeBaudrate(of(1, 2)), null)
})

test('the numbers of the parity and of the stop size go both ways', () => {
    assert.deepEqual(['none', 'odd', 'even', 'mark', 'space'].map(parityNumber), [1, 2, 3, 4, 5])
    assert.equal(parityNumber('EVEN'), 3)
    assert.equal(parityNumber('no-parity'), undefined)
    assert.equal(parityName(4), 'mark')
    // one and a half bits are 3 and two are 2
    assert.deepEqual([1, 1.5, 2].map(stopSizeNumber), [1, 3, 2])
    assert.deepEqual([StopSize.one, StopSize.oneAndAHalf, StopSize.two].map(stopSizeValue), [1, 1.5, 2])
    assert.equal(stopSizeNumber(3), undefined)
})

test('a command that comes in parts is put together before it is given', () => {
    const whole = Buffer.concat([of(0x31, 0x32), encodeCommand(Command.setControl, of(Control.rtsOff)), of(0x33)])
    const atOnce = read([whole])
    for (let cut = 1; cut < whole.length; cut++) {
        assert.deepEqual(joined(read([whole.subarray(0, cut), whole.subarray(cut)])), atOnce, `cut at ${cut}`)
    }
    // byte by byte, too
    const bytewise = joined(read([...whole].map(byte => of(byte))))
    assert.deepEqual(bytewise, atOnce)
    assert.deepEqual(atOnce, ['data 3132', 'command 5 0c', 'data 33'])
})

test('an IAC that is data ends no command: it is one of two, in data and in an argument', () => {
    assert.deepEqual(read([of(0x01, IAC, IAC, IAC, IAC, 0x02)]), ['data 01ffff02'])
    // a command whose argument holds an IAC, cut between the two
    const command = encodeCommand(Command.signature, of(IAC, 0x42))
    const cut = command.length - 4
    assert.deepEqual(read([command.subarray(0, cut), command.subarray(cut)]), ['command 0 ff42'])
})

test('WILL, WONT, DO and DONT are told apart from the data around them', () => {
    assert.deepEqual(read([of(0x41, IAC, WILL, COM_PORT_OPTION, 0x42, IAC, DONT, 24, 0x43)]), [
        'data 41',
        'option 251 44',
        'data 42',
        'option 254 24',
        'data 43',
    ])
    // one of them split between its IAC and its verb, and between its verb and its option
    const stream = of(0x41, IAC, WILL, 44, 0x42)
    for (const cuts of [[2], [3], [2, 3]]) {
        const parts = [stream]
        for (const at of cuts) {
            const last = parts.pop()!
            parts.push(last.subarray(0, at), last.subarray(at))
        }
        assert.deepEqual(read(parts), ['data 41', 'option 251 44', 'data 42'], `cut at ${cuts}`)
    }
})

test('a subnegotiation of another telnet option is passed over, and its bytes are not data', () => {
    assert.deepEqual(read([of(IAC, SB, SUPPRESS_GO_AHEAD, 0x01, IAC, SE, 0x41)]), ['data 41'])
})

test('a subnegotiation that ends with another command than SE is given, and that command is read', () => {
    assert.deepEqual(read([of(IAC, SB, 44, Command.setBaudrate, 0, IAC, WILL, 44, 0x41)]), [
        'command 1 00',
        'option 251 44',
        'data 41',
    ])
})

test('a lone IAC at the end of what came is held until what follows it is known', () => {
    assert.deepEqual(read([of(0x41, IAC)]), ['data 41'])
    assert.deepEqual(read([of(0x41, IAC), of(IAC, 0x42)]), ['data 41', 'data ff42'])
    assert.deepEqual(read([of(0x41, IAC), of(SB, 44, Command.setBaudrate, 0, 1, 0xc2, 0, IAC, SE)]), [
        'data 41',
        'command 1 0001c200',
    ])
})

test('other commands of telnet go by unnoticed, and an empty piece gives nothing', () => {
    assert.deepEqual(read([of(0x41, IAC, SE, IAC, 249, 0x42), of()]), ['data 4142'])
})

test('while it is not known that the stream is telnet at all, an IAC that begins no command here is data', () => {
    const lenient = (chunks: Buffer[]): string[] => {
        const given: string[] = []
        const decoder = new Rfc2217Decoder({
            data: data => given.push(`data ${hex(data)}`),
            command: () => given.push('command'),
            option: () => given.push('option'),
        } as Rfc2217Events)
        decoder.keepUnknownCommands = true
        for (const chunk of chunks) {
            decoder.push(chunk)
        }
        return given
    }
    // 0xFF in what a device sent through a server that speaks no telnet
    assert.deepEqual(joined(lenient([of(0x41, IAC, 0x42, IAC, 249, 0x43)])), ['data 41ff42fff943'])
    assert.deepEqual(joined(lenient([of(0x41, IAC), of(0x42)])), ['data 41ff42'])
    // the commands there are stay commands
    assert.deepEqual(lenient([encodeCommand(Command.setBaudrate, encodeBaudrate(9600)), of(0x41)]), ['command', 'data 41'])
})

test('the modem state is in one byte, the lines above their deltas', () => {
    assert.equal(ModemState.cts | ModemState.dsr | ModemState.ri | ModemState.cd, 0xf0)
    assert.equal(ModemState.ctsChanged | ModemState.dsrChanged | ModemState.riChanged | ModemState.cdChanged, 0x0f)
    assert.equal(Parity.request, 0)
    assert.equal(StopSize.request, 0)
})
