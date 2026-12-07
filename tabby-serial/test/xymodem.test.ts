import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    checksum,
    crc16,
    frame,
    LONG_BLOCK,
    SHORT_BLOCK,
    XyModemEnd,
    XyModemOptions,
    XyModemProgress,
    XyModemProtocol,
    XyModemSender,
    ymodemHeader,
} from '../src/fileTransfer/xymodem'

const SOH = 0x01
const STX = 0x02
const EOT = 0x04
const ACK = 0x06
const NAK = 0x15
const CAN = 0x18
const C = 0x43

/** Content made the same each time, with ^Z in it, which is also what pads a block */
function content (length: number): Buffer {
    const out = Buffer.alloc(length)
    for (let i = 0; i < length; i++) {
        out[i] = (i * 7 + 3) & 0xff
    }
    out[0] = 0x1a
    return out
}

test('the check of a block: the CRC of XMODEM, as it is known, and the sum of the bytes', () => {
    assert.equal(crc16(Buffer.from('123456789')), 0x31c3)
    assert.equal(crc16(Buffer.alloc(0)), 0)
    assert.equal(checksum(Buffer.from('123456789')), 0xdd)
    assert.equal(checksum(Buffer.alloc(0)), 0)
})

test('a block on the line: what says how long it is, its number and the complement of that, its data padded with ^Z, and its check', () => {
    const crc = frame(SOH, 1, Buffer.from('abc'), true)
    assert.equal(crc.length, SHORT_BLOCK + 5)
    assert.deepEqual([...crc.subarray(0, 6)], [SOH, 1, 0xfe, 0x61, 0x62, 0x63])
    assert.equal(crc[3 + SHORT_BLOCK - 1], 0x1a)
    const sum = crc16(crc.subarray(3, 3 + SHORT_BLOCK))
    assert.deepEqual([crc[3 + SHORT_BLOCK], crc[4 + SHORT_BLOCK]], [sum >> 8, sum & 0xff])

    const plain = frame(STX, 0, Buffer.from('ab'), false)
    assert.equal(plain.length, LONG_BLOCK + 4)
    assert.deepEqual([...plain.subarray(0, 5)], [STX, 0, 0xff, 0x61, 0x62])
    assert.equal(plain[3 + LONG_BLOCK], checksum(plain.subarray(3, 3 + LONG_BLOCK)))

    // data no shorter than the block is cut to it
    const long = frame(SOH, 7, Buffer.alloc(200, 0x41), true)
    assert.equal(long.length, SHORT_BLOCK + 5)
    assert.equal(long[3 + SHORT_BLOCK - 1], 0x41)
})

test('the header of YMODEM says the name, then the size in bytes, in a short block; none of it names no file', () => {
    const header = ymodemHeader('u-boot.bin', 123456)
    assert.equal(header.length, SHORT_BLOCK)
    assert.equal(header.subarray(0, header.indexOf(0)).toString(), 'u-boot.bin')
    assert.equal(header.subarray(header.indexOf(0) + 1).subarray(0, 6).toString(), '123456')
    assert.equal(header.at(-1), 0)
    const none = Buffer.alloc(SHORT_BLOCK)
    assert.equal(none.length, SHORT_BLOCK)
    assert.equal(none.some(byte => byte !== 0), false)
})

/** A sender on a clock and timers of their own, with what it wrote kept */
function rig (protocol: XyModemProtocol, file: Buffer, options: XyModemOptions = {}) {
    let clock = 0
    let nextId = 1
    let timers: { id: number, at: number, cb: () => void }[] = []
    const written: Buffer[] = []
    const progress: XyModemProgress[] = []
    /** What answers what the sender writes */
    let device: (data: Buffer) => void = () => undefined
    const sender = new XyModemSender(protocol, {
        name: 'f.bin',
        size: file.length,
        read: async (offset, length) => Promise.resolve(file.subarray(offset, offset + length)),
        write: data => {
            written.push(Buffer.from(data))
            device(Buffer.from(data))
        },
    }, {
        now: () => clock,
        setTimer: (cb, ms) => {
            const id = nextId++
            timers.push({ id, at: clock + ms, cb })
            return id
        },
        clearTimer: handle => { timers = timers.filter(timer => timer.id !== handle) },
        onProgress: state => progress.push(state),
        answerTimeoutMs: 1000,
        tries: 3,
        pollSettleMs: 50,
        ...options,
    })
    const settle = () => new Promise<void>(resolve => setImmediate(resolve))
    const advance = async (ms: number): Promise<void> => {
        const target = clock + ms
        for (;;) {
            const next = timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at).at(0)
            if (!next) {
                break
            }
            timers = timers.filter(timer => timer !== next)
            clock = next.at
            next.cb()
            await settle()
        }
        clock = target
        await settle()
    }
    /** Lets the sending go on until it is over, the clock going round with it: one begun already, or one begun here */
    const runToEnd = async (run: Promise<XyModemEnd> = sender.run()): Promise<XyModemEnd> => {
        // the clock goes on while the sending lasts: ten milliseconds at a time
        const going = (async () => {
            for (let i = 0; i < 4000; i++) {
                await advance(10)
            }
        })()
        await Promise.race([run, going])
        return run
    }
    return {
        sender,
        written,
        progress,
        advance,
        runToEnd,
        answeredBy: (handler: (data: Buffer) => void) => { device = handler },
    }
}

/** What the sender writes as one block: its type, its number and its data */
function blockOf (data: Buffer): { type: number, number: number, data: Buffer } {
    const length = data[0] === SOH ? SHORT_BLOCK : LONG_BLOCK
    return { type: data[0], number: data[1], data: Buffer.from(data.subarray(3, 3 + length)) }
}

/**
 * A device as U-Boot is with YMODEM, answering at once what it is given: the header is acknowledged
 * and the file asked for, each block acknowledged, the first EOT answered with NAK, the second
 * acknowledged and followed by the question whether another file comes.
 */
function uBootOnYmodem (r: ReturnType<typeof rig>, seen: { type: number, number: number, data: Buffer }[]): number[] {
    const eots: number[] = []
    r.answeredBy(data => {
        if (data[0] === SOH || data[0] === STX) {
            seen.push(blockOf(data))
            // after the header that names the file, and after the end, the device asks again
            void r.sender.take(Buffer.from(seen.length === 1 ? [ACK, C] : [ACK]))
        } else if (data[0] === EOT) {
            eots.push(data[0])
            void r.sender.take(Buffer.from(eots.length === 1 ? [NAK] : [ACK, C]))
        }
    })
    return eots
}

test('xmodem: each block in turn, numbered from 1 and round to 0 after 255, acknowledged before the next; then EOT', async () => {
    const file = content(SHORT_BLOCK * 257 + 10)
    const r = rig('xmodem', file, { waitForDeviceMs: 5000 })
    const seen: { type: number, number: number, data: Buffer }[] = []
    r.answeredBy(data => {
        if (data[0] === SOH || data[0] === STX) {
            seen.push({ type: data[0], number: data[1], data: Buffer.from(data.subarray(3, 3 + (data[0] === SOH ? SHORT_BLOCK : LONG_BLOCK))) })
            void r.sender.take(Buffer.from([ACK]))
        } else if (data[0] === EOT) {
            void r.sender.take(Buffer.from([ACK]))
        }
    })
    void r.sender.take(Buffer.from('C'))
    const end = await r.runToEnd()
    assert.deepEqual(end.outcome, 'sent')
    assert.deepEqual(seen.map(s => s.type), new Array(258).fill(SOH))
    assert.deepEqual(seen.slice(0, 2).map(s => s.number), [1, 2])
    assert.deepEqual(seen.slice(254, 258).map(s => s.number), [255, 0, 1, 2])
    // the file as the device has it, the last block padded
    assert.deepEqual(Buffer.concat(seen.map(s => s.data)), Buffer.concat([file, Buffer.alloc(SHORT_BLOCK - 10, 0x1a)]))
    assert.equal(r.written.at(-1)!.length, 1)
    assert.equal(r.written.at(-1)![0], EOT)
    assert.deepEqual(r.progress.filter(p => p.phase === 'done').map(p => [p.phase, p.sent, p.total]), [['done', file.length, file.length]])
})

test('ymodem: the header, then the file in a long block with the last of it in a short one, then EOT said twice for U-Boot, then the header that names no file', async () => {
    const file = content(LONG_BLOCK + 100)
    const r = rig('ymodem', file)
    const seen: { type: number, number: number, data: Buffer }[] = []
    const eots = uBootOnYmodem(r, seen)
    // the device asks for the first block
    void r.sender.take(Buffer.from('C'))
    const end = await r.runToEnd()
    assert.deepEqual(end.outcome, 'sent')
    assert.deepEqual(seen.map(s => [s.type, s.number]), [[SOH, 0], [STX, 1], [SOH, 2], [SOH, 0]])
    // the header, then the file with its last 100 bytes in a short block
    assert.equal(seen[0].data.subarray(0, 5).toString(), 'f.bin')
    assert.deepEqual(Buffer.concat([seen[1].data, seen[2].data]).subarray(0, file.length), file)
    assert.equal(eots.length, 2)
    // nothing was sent before the device asked for it, or before what went before it was acknowledged
    assert.deepEqual(r.progress.map(p => [p.phase, p.sent]), [['waiting', 0], ['sending', 0], ['sending', LONG_BLOCK], ['sending', file.length], ['done', file.length]])
})

test('a file with nothing in it: one block of padding by XMODEM; by YMODEM the header, the end, and no file after', async () => {
    const x = rig('xmodem', Buffer.alloc(0))
    const xSeen: number[] = []
    x.answeredBy(data => {
        xSeen.push(data[0])
        void x.sender.take(Buffer.from([ACK]))
    })
    void x.sender.take(Buffer.from('C'))
    assert.deepEqual((await x.runToEnd()).outcome, 'sent')
    assert.deepEqual(xSeen, [SOH, EOT])
    assert.equal(x.written[0].length, SHORT_BLOCK + 5)

    const y = rig('ymodem', Buffer.alloc(0))
    const ySeen: { type: number, number: number, data: Buffer }[] = []
    const yEots = uBootOnYmodem(y, ySeen)
    void y.sender.take(Buffer.from('C'))
    assert.deepEqual((await y.runToEnd()).outcome, 'sent')
    assert.deepEqual(ySeen.map(s => [s.type, s.number]), [[SOH, 0], [SOH, 0]])
    assert.equal(yEots.length, 2)
})

test('what the port brings: the bytes of the protocol are taken out, and what the device says is given back to go on to the terminal', async () => {
    const r = rig('xmodem', content(10))
    // U-Boot's banner, with words beginning with C in it, then its question
    assert.equal(r.sender.take(Buffer.from('## Ready for binary (xmodem) download to 0x47800000 at 115200 bps...\r\n')).toString(), '## Ready for binary (xmodem) download to 0x47800000 at 115200 bps...\r\n')
    assert.equal(r.sender.take(Buffer.from('Using CRC checks; Continue means go on\r\n')).toString(), 'Using CRC checks; Continue means go on\r\n')
    // a C on its own is held back until it is told: nothing follows, so it is the question
    assert.equal(r.sender.take(Buffer.from('C')).length, 0)
    await r.advance(60)
    // a C that a word goes on from is a letter
    assert.equal(r.sender.take(Buffer.from('Crc so\r\n')).toString(), 'Crc so\r\n')
    // ...also when the word comes in another piece
    assert.equal(r.sender.take(Buffer.from('C')).length, 0)
    assert.equal(r.sender.take(Buffer.from('ontinues\r\n')).toString(), 'Continues\r\n')
    // a C right after something that is not the start of a line is a letter too
    assert.equal(r.sender.take(Buffer.from('ok C? yes\r\n')).toString(), 'ok C? yes\r\n')
    // an answer is taken out
    assert.equal(r.sender.take(Buffer.from([ACK])).length, 0)
})

test('a device that refuses the file with CAN twice: said refused, and the sending stops', async () => {
    const r = rig('ymodem', content(5000))
    void r.sender.take(Buffer.from('C'))
    r.answeredBy(data => {
        if (data[0] === SOH) {
            void r.sender.take(Buffer.from([CAN, CAN]))
        }
    })
    const end = await r.runToEnd()
    assert.deepEqual(end, { outcome: 'refused' })
    assert.equal(r.progress.at(-1)?.phase, 'sending')
})

test('cancelled while waiting for the device: said cancelled, nothing sent', async () => {
    const r = rig('ymodem', content(5000), { waitForDeviceMs: 60_000 })
    const run = r.sender.run()
    await r.advance(500)
    r.sender.cancel()
    assert.deepEqual(await run, { outcome: 'cancelled' })
    assert.deepEqual(r.written, [])
})

test('xmodem: EOT answered with NAK is said again until acknowledged; silence has the file held not ended', async () => {
    const file = content(10)
    const polite = rig('xmodem', file)
    let eots = 0
    polite.answeredBy(data => {
        if (data[0] === EOT) {
            eots++
            void polite.sender.take(Buffer.from(eots === 1 ? [NAK] : [ACK]))
        } else {
            void polite.sender.take(Buffer.from([ACK]))
        }
    })
    void polite.sender.take(Buffer.from('C'))
    assert.deepEqual((await polite.runToEnd()).outcome, 'sent')
    assert.equal(eots, 2)

    const gone = rig('xmodem', file, { tries: 2 })
    gone.answeredBy(data => {
        if (data[0] !== EOT) {
            void gone.sender.take(Buffer.from([ACK]))
        }
    })
    void gone.sender.take(Buffer.from('C'))
    assert.deepEqual(await gone.runToEnd(), { outcome: 'unanswered', block: -1 })
    assert.equal(gone.written.filter(b => b[0] === EOT).length, 2)
})

test('xmodem with the device asking with NAK: blocks checked by a checksum, one byte at their end', async () => {
    const r = rig('xmodem', content(200))
    r.answeredBy(data => {
        // what has a checksum, one byte, at its end is taken; EOT too
        void r.sender.take(Buffer.from([data[0] === EOT || data.length === SHORT_BLOCK + 4 ? ACK : NAK]))
    })
    void r.sender.take(Buffer.from([NAK]))
    const end = await r.runToEnd()
    assert.equal(end.outcome, 'sent')
    assert.deepEqual(r.written.filter(b => b[0] === SOH).map(b => b.length), [SHORT_BLOCK + 4, SHORT_BLOCK + 4])
})

test('xmodem: a device asking with NAK once too many, before anything came, does not have a block sent twice: a NAK from before a block is not said to it', async () => {
    const r = rig('xmodem', content(SHORT_BLOCK * 2 + 10))
    r.answeredBy(data => {
        void r.sender.take(Buffer.from([data[0] === EOT || data.length === SHORT_BLOCK + 4 ? ACK : NAK]))
    })
    void r.sender.take(Buffer.from([NAK]))
    void r.sender.take(Buffer.from([NAK]))
    const end = await r.runToEnd()
    assert.equal(end.outcome, 'sent')
    assert.deepEqual(r.written.map(b => b[0]), [SOH, SOH, SOH, EOT])
})

test('xmodem: a block said over with NAK, the device asking anew in the same breath: the block sent again once, and what follows once each', async () => {
    const r = rig('xmodem', content(SHORT_BLOCK * 2))
    const copies: number[] = []
    let ofFirst = 0
    r.answeredBy(data => {
        if (data[0] === EOT) {
            copies.push(0)
            void r.sender.take(Buffer.from([ACK]))
        } else {
            copies.push(data[1])
            if (data[1] === 1 && ++ofFirst === 1) {
                void r.sender.take(Buffer.from([NAK, C]))
            } else {
                void r.sender.take(Buffer.from([ACK]))
            }
        }
    })
    void r.sender.take(Buffer.from('C'))
    const end = await r.runToEnd()
    assert.equal(end.outcome, 'sent')
    assert.deepEqual(copies, [1, 1, 2, 0])
})

test('xmodem: the question anew comes in a piece of its own, after the copy began: what is said to the copy on top of that is not taken as said to the block after', async () => {
    const r = rig('xmodem', content(SHORT_BLOCK * 2))
    /** What went over, by block number; EOT as 0 */
    const copies: number[] = []
    /** The answers the device holds back, for the test to let go */
    const late: (() => void)[] = []
    const answerLater = () => { late.push(() => { void r.sender.take(Buffer.from([ACK])) }) }
    let ofFirst = 0
    r.answeredBy(data => {
        if (data[0] === EOT) {
            copies.push(0)
            void r.sender.take(Buffer.from([ACK]))
            return
        }
        copies.push(data[1])
        if (data[1] !== 1) {
            answerLater()
        } else if (++ofFirst === 1) {
            void r.sender.take(Buffer.from([NAK]))
            setImmediate(() => { void r.sender.take(Buffer.from('C')) })
        } else if (ofFirst === 2) {
            answerLater()
        } else {
            // one copy too many: the late answer to the one before comes with it, and for this one a NAK, later
            late.shift()?.()
            setImmediate(() => { void r.sender.take(Buffer.from([NAK])) })
        }
    })
    /** Lets what the device put off come */
    const turn = () => new Promise<void>(resolve => setImmediate(resolve))
    void r.sender.take(Buffer.from('C'))
    const run = r.sender.run()
    await r.advance(60)
    await turn()
    await r.advance(60)
    await turn()
    // the line is waited for: the NAK is dropped, and the second block goes out, to be answered late
    await r.advance(60)
    late.at(-1)?.()
    const end = await r.runToEnd(run)
    assert.equal(end.outcome, 'sent')
    assert.deepEqual(copies, [1, 1, 1, 2, 0])
})

test('whether the device has asked is told: not while it is waited for, and so from the moment it asks', async () => {
    const r = rig('ymodem', content(5000), { waitForDeviceMs: 60_000 })
    assert.equal(r.sender.asked, false)
    const run = r.sender.run()
    await r.advance(500)
    assert.equal(r.sender.asked, false)
    void r.sender.take(Buffer.from('C'))
    await r.advance(100)
    assert.equal(r.sender.asked, true)
    r.sender.cancel()
    assert.deepEqual(await run, { outcome: 'cancelled' })
})

test('the file cannot be read: said failed, with what was the matter, and nothing more goes on the port', async () => {
    const written: Buffer[] = []
    const sender = new XyModemSender('xmodem', {
        name: 'f', size: 10,
        read: async () => { throw new Error('EBUSY: device or resource busy') },
        write: data => { written.push(Buffer.from(data)) },
    }, { waitForDeviceMs: 3000, answerTimeoutMs: 500 })
    void sender.take(Buffer.from('C'))
    const end = await sender.run()
    assert.equal(end.outcome, 'failed')
    assert.equal(end.outcome === 'failed' && end.error.message, 'EBUSY: device or resource busy')
    assert.deepEqual(written, [])
})
