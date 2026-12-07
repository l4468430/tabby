import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { XyModemEnd, XyModemOptions, XyModemProgress, XyModemProtocol, XyModemSender } from '../src/fileTransfer/xymodem'

// The sender is tried against a device written on its own, in Python, from the protocol: the way
// U-Boot takes a file with loadx and loady. It is spoken to over pipes, as over a line.

const DEVICE = fileURLToPath(new URL('./xymodemDevice.py', import.meta.url))
const PYTHON = process.env.PYTHON ?? 'python'

const python = spawnSync(PYTHON, ['-c', 'import binascii'], { stdio: 'ignore' })
const hasPython = python.error === undefined && python.status === 0

/** Content that is not all alike, and the same each time */
function content (length: number): Buffer {
    const out = Buffer.alloc(length)
    let state = 20261207
    for (let i = 0; i < length; i++) {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
        out[i] = (state >>> 16) & 0xff
    }
    // the padding is ^Z: content with that byte in it tells the padding apart
    for (let i = 0; i < length; i += 97) {
        out[i] = 0x1a
    }
    return out
}

interface Transfer {
    end: XyModemEnd
    /** What came back that is not the protocol: the device's words */
    said: Buffer
    /** What the device says went, as it tells it at its end */
    facts: Record<string, any>
    received: Buffer
    progress: XyModemProgress[]
}

/**
 * Sends `file` to the device with the flags given, and says how that went for both.
 */
async function transfer (protocol: XyModemProtocol, file: Buffer, flags: string[] = [], options: XyModemOptions = {}, tune?: (sender: XyModemSender) => void): Promise<Transfer> {
    const directory = mkdtempSync(join(tmpdir(), 'xymodem-'))
    const out = join(directory, 'received.bin')
    const child = spawn(PYTHON, [DEVICE, protocol, out, ...flags], { stdio: ['pipe', 'pipe', 'pipe'] })
    const progress: XyModemProgress[] = []
    const said: number[] = []
    let told = ''
    const sender = new XyModemSender(protocol, {
        name: 'firmware.bin',
        size: file.length,
        read: async (offset, length) => Promise.resolve(file.subarray(offset, offset + length)),
        write: data => { child.stdin.write(data) },
    }, { waitForDeviceMs: 30_000, answerTimeoutMs: 4000, ...options, onProgress: state => progress.push(state) })
    child.stdout.on('data', (chunk: Buffer) => {
        for (const byte of sender.take(chunk)) {
            said.push(byte)
        }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => { told += text })
    const exited = new Promise<number | null>(resolve => child.on('close', resolve))
    tune?.(sender)
    const end = await sender.run()
    child.stdin.end()
    const code = await Promise.race([exited, new Promise<null>(resolve => setTimeout(() => resolve(null), 10_000))])
    if (code === null) {
        child.kill()
    }
    const lastLine = told.trim().split('\n').find(line => line.startsWith('{'))
    const facts = lastLine ? JSON.parse(lastLine) : {}
    return {
        end,
        said: Buffer.from(said),
        facts,
        // the file as the device has it, when it says it has it
        received: String(facts.result ?? '').startsWith('done') ? readFileSync(out) : Buffer.alloc(0),
        progress,
        ...(directory && { directory }),
    } as Transfer
}

// the folders the devices wrote in are done away with after each transfer
const made: string[] = []
const sending = async (...args: Parameters<typeof transfer>): Promise<Transfer> => {
    const result = await transfer(...args)
    if (result.directory) {
        made.push(result.directory)
    }
    return result
}

test('ymodem: the file goes block by block, checked by the device with a CRC of its own; it has it whole, and knows its name and size', { skip: !hasPython }, async () => {
    const file = content(2500)
    const r = await sending('ymodem', file)
    assert.deepEqual(r.end.outcome, 'sent')
    assert.deepEqual(r.received, file)
    assert.deepEqual([r.facts.result, r.facts.name, r.facts.size, r.facts.bytes, r.facts.blocks], ['done', 'firmware.bin', 2500, 2500, 3])
    assert.deepEqual(r.said, Buffer.alloc(0))
    // acknowledged block by block, and told so
    assert.deepEqual(r.progress.map(p => [p.phase, p.sent]), [['waiting', 0], ['sending', 0], ['sending', 1024], ['sending', 2048], ['sending', 2500], ['done', 2500]])
})

test('ymodem: a file that fills whole blocks exactly, and one of a block and nothing more', { skip: !hasPython }, async () => {
    for (const length of [1024, 2048, 130, 1]) {
        const file = content(length)
        const r = await sending('ymodem', file)
        assert.deepEqual([length, r.end.outcome], [length, 'sent'])
        assert.deepEqual(r.received, file)
    }
})

test('ymodem: what the device says before it asks goes on to the terminal as it was, and no C of its words is taken for asking', { skip: !hasPython }, async () => {
    const file = content(600)
    const r = await sending('ymodem', file, ['--banner'])
    assert.deepEqual(r.end.outcome, 'sent')
    assert.deepEqual(r.received, file)
    assert.equal(r.said.toString('binary'), '## Ready for binary (ymodem) download to 0x47800000 at 115200 bps...\r\nUsing CRC checks; Continue means go on\r\n')
})

test('a block the device answers with NAK is sent again, whole, and the file is had right', { skip: !hasPython }, async () => {
    const file = content(3000)
    const r = await sending('ymodem', file, ['--nak-after', '2'])
    assert.deepEqual([r.end.outcome, r.facts.blocks], ['sent', 3])
    assert.deepEqual(r.received, file)
    const x = await sending('xmodem', file.subarray(0, 300), ['--nak-after', '1'])
    assert.equal(x.end.outcome, 'sent')
})

test('ymodem: a device that goes by the size and stops listening at the last block has the file all the same', { skip: !hasPython }, async () => {
    const file = content(1500)
    const r = await sending('ymodem', file, ['--stop-at-length'])
    assert.deepEqual([r.end.outcome, r.facts.result], ['sent', 'done, then silent'])
    assert.deepEqual(r.received, file)
})

test('xmodem: the file goes in blocks of 128, padded to the last one, each checked by the device with a CRC of its own', { skip: !hasPython }, async () => {
    const file = content(300)
    const r = await sending('xmodem', file)
    assert.deepEqual(r.end.outcome, 'sent')
    assert.equal(r.facts.crc, true)
    assert.deepEqual(r.received, Buffer.concat([file, Buffer.alloc(84, 0x1a)]))
})

test('xmodem as the device asks for it, with a checksum rather than a CRC', { skip: !hasPython }, async () => {
    const file = content(500)
    const r = await sending('xmodem', file, ['--checksum'])
    assert.deepEqual([r.end.outcome, r.facts.crc], ['sent', false])
    assert.deepEqual(r.received, Buffer.concat([file, Buffer.alloc(12, 0x1a)]))
})

test('a device that cancels the transfer: said refused', { skip: !hasPython }, async () => {
    const r = await sending('ymodem', content(4000), ['--cancel-after', '1'])
    assert.deepEqual(r.end, { outcome: 'refused' })
})

test('a device that stops answering: said where it stopped, after the block was sent as many times as asked', { skip: !hasPython }, async () => {
    const beganAt = Date.now()
    const r = await sending('ymodem', content(4000), ['--silent-after', '1'], { answerTimeoutMs: 600, tries: 3 })
    // the device said nothing to block 1, answered three times over with silence
    assert.deepEqual(r.end, { outcome: 'unanswered', block: 1 })
    // three goes at the block, each waited for: not the ten of the setting, which would take minutes
    assert.ok(Date.now() - beganAt < 600 * 3 + 5000)
    const x = await sending('xmodem', content(300), ['--silent-after', '1'], { answerTimeoutMs: 600, tries: 2 })
    assert.deepEqual(x.end, { outcome: 'unanswered', block: 1 })
})

test('cancelled here in the middle: said cancelled, and the device is left waiting for no more than it was', { skip: !hasPython }, async () => {
    const r = await sending('ymodem', content(6000), [], {}, sender => {
        sender.cancel()
    })
    assert.deepEqual(r.end, { outcome: 'cancelled' })
})

test('no device asking for the file in the time given: said not started, after that time', async () => {
    let clock = 10_000
    let nextId = 1
    let timers: { id: number, at: number, cb: () => void }[] = []
    const written: Buffer[] = []
    const sender = new XyModemSender('ymodem', {
        name: 'f', size: 10,
        read: async () => Promise.resolve(Buffer.alloc(10)),
        write: data => { written.push(data) },
    }, {
        now: () => clock,
        setTimer: (cb, ms) => {
            const id = nextId++
            timers.push({ id, at: clock + ms, cb })
            return id
        },
        clearTimer: handle => { timers = timers.filter(timer => timer.id !== handle) },
        waitForDeviceMs: 2500,
        answerTimeoutMs: 500,
    })
    const run = sender.run()
    const settle = () => new Promise<void>(resolve => setImmediate(resolve))
    /** Lets what is due by now go off, in order, the sending going on after each */
    const fireWhatIsDue = async (): Promise<void> => {
        const due = timers.filter(item => item.at <= clock).sort((a, b) => a.at - b.at)
        for (const item of due) {
            timers = timers.filter(other => other !== item)
            clock = item.at
            item.cb()
            await settle()
        }
    }
    // half a second after half a second, for five seconds
    for (let step = 1; step <= 10; step++) {
        clock = 10_000 + step * 500
        await fireWhatIsDue()
        await settle()
    }
    const end = await run
    assert.deepEqual([end.outcome, end.waitedMs], ['not started', 2500])
    assert.deepEqual(written, [])
})

test.after(() => {
    for (const directory of made) {
        rmSync(directory, { recursive: true, force: true })
    }
})
