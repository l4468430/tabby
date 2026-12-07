import assert from 'node:assert/strict'
import { test } from 'node:test'
// by its file, as the lint looks at the sources of this plugin alone: the same module `tabby-terminal` gives at run time
import { SessionMiddlewareStack } from '../../tabby-terminal/src/api/middleware'
import type { SerialSession } from '../src/api'
import { SerialFileTransfer } from '../src/fileTransfer/serialFileTransfer'

// The transfer as it stands in a session: what goes over the session's middleware, and what is
// kept from the port. The session here is a middleware stack of the terminal plugin's own, and
// what the transfer writes down the port; the device answers from the test.

const SOH = 0x01
const EOT = 0x04
const ACK = 0x06
const NAK = 0x15
const C = 0x43

/** Lets real time pass until what is waited for is so; gives up after two seconds */
async function until (so: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !so(); i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 5))
    }
}

/** A session with nothing but its middleware stack: what reaches the port, and what goes on to the terminal, are kept */
function rig () {
    const stack = new SessionMiddlewareStack()
    const toPort: Buffer[] = []
    const shown: Buffer[] = []
    stack.outputToSession$.subscribe(data => { toPort.push(Buffer.from(data)) })
    stack.outputToTerminal$.subscribe(data => { shown.push(Buffer.from(data)) })
    let device: (data: Buffer) => void = () => undefined
    const session = {
        middleware: stack,
        write: (data: Buffer) => {
            toPort.push(Buffer.from(data))
            device(Buffer.from(data))
        },
    } as unknown as SerialSession
    return {
        stack,
        toPort,
        shown,
        session,
        answerWith: (handler: (data: Buffer) => void) => { device = handler },
    }
}

const file = Buffer.from('firmware, more or less')
const ofFile = (offset: number, length: number) => Promise.resolve(file.subarray(offset, offset + length))

/** What each packet that reached the port opens with: its type and its number, or EOT alone */
const openings = (packets: Buffer[]) => packets.map(packet => packet.length === 1 ? [packet[0]] : [packet[0], packet[1]])

test('ymodem through a session: what is typed goes on until the device asks, and is kept from the port while the file goes; what the device says is shown, and not its bytes of the protocol', async () => {
    const r = rig()
    const held: number[] = []
    const transfer = new SerialFileTransfer(r.session, 'ymodem', { name: 'fw.bin', size: file.length, read: ofFile }, () => held.push(1))
    // the device as U-Boot is: the header acknowledged and the file asked for, each block
    // acknowledged, the first EOT answered with NAK, the second acknowledged and the question
    // whether another file follows asked, which the header naming none answers
    let eots = 0
    r.answerWith(data => {
        if (data[0] === EOT) {
            eots++
            r.stack.feedFromSession(Buffer.from(eots === 1 ? [NAK] : [ACK, C]))
        } else {
            const named = data[1] === 0 && data[3] !== 0
            r.stack.feedFromSession(Buffer.from(named ? [ACK, C] : [ACK]))
        }
    })

    const run = transfer.run()
    // nothing is asked yet: what is typed goes on, as the command that has the device ask
    assert.equal(transfer.asked, false)
    r.stack.feedFromTerminal(Buffer.from('loady\r'))
    assert.deepEqual(r.toPort.map(packet => packet.toString()), ['loady\r'])

    // the device says what it says, and asks
    r.stack.feedFromSession(Buffer.from('## Ready for binary (ymodem) download\r\nC'))
    await until(() => transfer.asked)
    assert.equal(transfer.asked, true)
    assert.equal(r.shown.map(packet => packet.toString()).join(''), '## Ready for binary (ymodem) download\r\n')

    // from now on nothing typed reaches the port, and it is said so once
    r.stack.feedFromTerminal(Buffer.from('x'))
    r.stack.feedFromTerminal(Buffer.from('y'))
    assert.equal(held.length, 1)

    const end = await run
    assert.equal(end.outcome, 'sent')
    // the command typed, then the header, the file in a short block, EOT twice, and the header that names no file
    const packets = r.toPort.slice(1)
    assert.deepEqual(openings(packets), [[SOH, 0], [SOH, 1], [EOT], [EOT], [SOH, 0]])
    assert.equal(packets[1].subarray(3, 3 + file.length).toString(), file.toString())
    assert.equal(packets[0].subarray(3, 3 + 6).toString(), 'fw.bin')

    // the session is as it was: what is typed goes on, and what the port brings is shown as it comes
    r.stack.feedFromTerminal(Buffer.from('boot\r'))
    assert.equal(r.toPort.at(-1)?.toString(), 'boot\r')
    r.stack.feedFromSession(Buffer.from('## Booting kernel\r\n'))
    assert.equal(r.shown.at(-1)?.toString(), '## Booting kernel\r\n')
    assert.equal(r.stack.middlewares.length, 1)
})

test('cancelled while the device is waited for: said cancelled, nothing of the file on the port, the session as it was', async () => {
    const r = rig()
    const transfer = new SerialFileTransfer(r.session, 'xmodem', { name: 'f', size: file.length, read: ofFile })
    const run = transfer.run()
    r.stack.feedFromTerminal(Buffer.from('x'))
    assert.equal(r.toPort.length, 1)
    transfer.cancel()
    assert.deepEqual(await run, { outcome: 'cancelled' })
    assert.deepEqual(r.toPort.map(packet => packet.toString()), ['x'])
    assert.equal(r.stack.middlewares.length, 1)
})

test('cancelled in the middle of the file: said cancelled, and what the device says after is shown as it comes, protocol bytes or not', async () => {
    const r = rig()
    const transfer = new SerialFileTransfer(r.session, 'xmodem', { name: 'f', size: file.length, read: ofFile })
    // the device asks with NAK, for a checksum, and says nothing to the block
    const run = transfer.run()
    r.stack.feedFromSession(Buffer.from([NAK]))
    await until(() => r.toPort.length === 1)
    assert.equal(transfer.asked, true)
    transfer.cancel()
    assert.deepEqual(await run, { outcome: 'cancelled' })
    assert.deepEqual(openings(r.toPort), [[SOH, 1]])
    r.stack.feedFromSession(Buffer.from([ACK, C]))
    assert.deepEqual([...r.shown.at(-1)!], [ACK, C])
    assert.equal(r.stack.middlewares.length, 1)
})
