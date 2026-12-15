import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LineCapablePort, ModemLines } from '../src/modemLines'

interface Asked { brk: boolean, cts: boolean, dtr: boolean, rts: boolean }

/** A port that keeps what it was last asked, answers a moment later, and refuses what `refuses` says */
function fakePort (refuses: (options: Asked) => Error | null = () => null): LineCapablePort & { asked: Asked[], has: Asked } {
    const port = {
        isOpen: true,
        asked: [] as Asked[],
        has: { brk: false, cts: false, dtr: true, rts: true } as Asked,
        set (_options: Asked, _callback: (error?: Error | null) => void): void {
            throw new Error('set in the making of the port')
        },
    }
    port.set = (options, callback) => {
        port.asked.push(options)
        const error = refuses(options)
        if (!error) {
            port.has = { ...options }
        }
        // the library answers a moment later, never while the call is being made
        setTimeout(() => callback(error), 1)
    }
    return port
}

/**
 * Lines on the given port. The pauses are not waited but held until `release` is called, so that a
 * test can act while a Break is held; the failures meant for the log are collected.
 */
function linesOn (port: LineCapablePort | null) {
    const failures: Error[] = []
    const waits: number[] = []
    let release: () => void = () => { /* nothing is waiting */ }
    const lines = new ModemLines(
        () => port,
        error => failures.push(error),
        ms => {
            waits.push(ms)
            return new Promise<void>(resolve => { release = resolve })
        },
    )
    return { lines, failures, waits, release: () => release() }
}

const ALL = { brk: false, cts: false, dtr: true, rts: true }

/** The port answers in its own time, and a timer may be late: so it is waited until `so` holds, not for a fixed while */
async function until (so: () => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms
    while (!so() && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 5))
    }
}

test('a port opens with DTR and RTS raised, and a change names all the lines, as the library would fill in the rest with its own', async () => {
    const port = fakePort()
    const { lines } = linesOn(port)
    assert.deepEqual([lines.dtr, lines.rts], [true, true])
    lines.setDTR(false)
    assert.deepEqual(port.asked, [{ ...ALL, dtr: false }])
    assert.deepEqual([lines.dtr, lines.rts], [false, true])
})

test('setLines sets what it is given and leaves the rest, and has resolved once the port has them', async () => {
    const port = fakePort()
    const { lines } = linesOn(port)
    await lines.setLines({ rts: false })
    assert.deepEqual([lines.dtr, lines.rts], [true, false])
    assert.deepEqual(port.has, { ...ALL, rts: false })
    await lines.setLines({ dtr: false, rts: true })
    assert.deepEqual(port.has, { ...ALL, dtr: false })
    assert.equal(port.asked.length, 2)
})

test('a port that cannot take the lines hands back its word, and the lines are as they were', async () => {
    const refused = new Error('No modem lines on this device')
    const port = fakePort(options => (!options.dtr ? refused : null))
    const { lines } = linesOn(port)
    await assert.rejects(lines.setLines({ dtr: false, rts: false }), refused)
    assert.deepEqual([lines.dtr, lines.rts], [true, true])
    assert.deepEqual(port.has, ALL)
    // what the port says that is no Error is made into one
    const odd = fakePort(() => 'nope' as unknown as Error)
    const oddLines = new ModemLines(() => odd, () => { /* never called by setLines */ })
    await assert.rejects(oddLines.setLines({ dtr: false }), /nope/)
})

test('what the buttons of the toolbar do: a failure goes to the log, and to nothing else', async () => {
    const refused = new Error('No modem lines on this device')
    const { lines, failures } = linesOn(fakePort(() => refused))
    lines.setDTR(false)
    lines.setRTS(false)
    lines.sendBreak()
    await until(() => failures.length >= 3)
    assert.equal(failures.length, 3)
    assert.ok(failures.every(error => error === refused))
})

test('a button whose change the port refuses leaves the line as it was, so that what is shown is what the port has', async () => {
    const { lines, failures } = linesOn(fakePort(options => (options.dtr ? null : new Error('kept high'))))
    lines.setDTR(false)
    await until(() => failures.length >= 1)
    assert.equal(lines.dtr, true)
    assert.equal(lines.rts, true)
})

test('Break is a line like the others for setLines, and whether it is held can be read', async () => {
    const port = fakePort()
    const { lines } = linesOn(port)
    assert.equal(lines.brk, false)
    await lines.setLines({ brk: true, rts: false })
    assert.equal(lines.brk, true)
    assert.deepEqual(port.has, { ...ALL, brk: true, rts: false })
    await lines.setLines({ brk: false })
    assert.equal(lines.brk, false)
    assert.deepEqual(port.has, { ...ALL, rts: false })
    // refused: Break is not left held
    const refusing = fakePort(options => (options.brk ? new Error('no Break') : null))
    const refused = linesOn(refusing)
    await assert.rejects(refused.lines.setLines({ brk: true }), /no Break/)
    assert.equal(refused.lines.brk, false)
})

test('lines set from another end of the port are taken as they are told, and the port is asked nothing', async () => {
    const port = fakePort()
    const took: string[] = []
    const lines = new ModemLines(() => port, () => assert.fail('nothing fails'), undefined, () => took.push('changed'))
    lines.adopt({ dtr: false, brk: true })
    assert.deepEqual([lines.dtr, lines.rts, lines.brk], [false, true, true])
    // what is left out stays as it was
    lines.adopt({ rts: false })
    assert.deepEqual([lines.dtr, lines.rts, lines.brk], [false, false, true])
    assert.deepEqual(port.asked, [])
    assert.deepEqual(took, [])
    // and the next change from here names all the lines as they now are
    await lines.setLines({ dtr: true })
    assert.deepEqual(port.has, { ...ALL, rts: false, brk: true })
})

test('whoever keeps another end of the port told is told once the port took a change, and only then', async () => {
    const port = fakePort()
    const took: string[] = []
    const lines = new ModemLines(() => port, () => assert.fail('nothing fails'), undefined, () => took.push('changed'))
    await lines.setLines({ dtr: false })
    lines.setRTS(false)
    await until(() => took.length >= 2)
    assert.equal(took.length, 2)
    const held = lines.holdBreak(10)
    await until(() => took.length >= 4)
    await held
    assert.equal(took.length, 4)

    // not when the port refuses, and not when there is no port to tell
    const refusing = fakePort(() => new Error('no'))
    const failures: Error[] = []
    const quiet = new ModemLines(() => refusing, error => failures.push(error), undefined, () => took.push('refused'))
    await quiet.setLines({ dtr: false }).catch(() => undefined)
    await new ModemLines(() => null, () => assert.fail('nothing fails'), undefined, () => took.push('no port')).setLines({ rts: false })
    assert.equal(took.length, 4)
    assert.equal(failures.length, 0)
})

test('a port that is not open, or not there, is asked nothing: what is asked of it resolves, and the lines are kept for when it is', async () => {
    const port = fakePort()
    port.isOpen = false
    const { lines, waits, release } = linesOn(port)
    await lines.setLines({ dtr: false })
    const held = lines.holdBreak(200)
    await until(() => waits.length === 1)
    assert.deepEqual(waits, [200])
    release()
    await held
    assert.deepEqual(port.asked, [])
    assert.equal(lines.dtr, false)
    const gone = new ModemLines(() => null, () => assert.fail('nothing fails'))
    await gone.setLines({ rts: false })
    await gone.holdBreak()
    assert.equal(gone.rts, false)
})

test('a set() that throws in the making of the port is a failure too, not an exception', async () => {
    const port = fakePort()
    port.set = () => {
        throw new Error('set in the making of the port')
    }
    const { lines } = linesOn(port)
    await assert.rejects(lines.setLines({ dtr: false }), /in the making/)
})

test('Break is held for as long as asked, with the lines as they are, and let go after', async () => {
    const port = fakePort()
    const { lines, waits, release } = linesOn(port)
    const held = lines.holdBreak(250)
    await until(() => waits.length === 1)
    assert.deepEqual(port.asked, [{ ...ALL, brk: true }])
    assert.deepEqual(waits, [250])
    release()
    await held
    assert.deepEqual(port.asked, [{ ...ALL, brk: true }, ALL])
})

test('lines set while Break is held reach the port with Break still held, and stay once it is let go', async () => {
    const port = fakePort()
    const { lines, waits, release } = linesOn(port)
    const held = lines.holdBreak(1000)
    await until(() => waits.length === 1)
    await lines.setLines({ rts: false })
    assert.deepEqual(port.asked[1], { ...ALL, brk: true, rts: false })
    release()
    await held
    assert.deepEqual(port.asked[2], { ...ALL, rts: false })
    assert.deepEqual([lines.dtr, lines.rts], [true, false])
})

test('a port that cannot take Break: holdBreak says so, waits for nothing, and Break is not left held', async () => {
    const refused = new Error('Break is not supported')
    const port = fakePort(options => (options.brk ? refused : null))
    const { lines, waits } = linesOn(port)
    await assert.rejects(lines.holdBreak(500), refused)
    assert.deepEqual(waits, [])
    assert.deepEqual(port.asked.at(-1), ALL)
    assert.equal(port.has.brk, false)
})

test('Break let go by way of the toolbar button is not waited for', async () => {
    const port = fakePort()
    const { lines, waits, release } = linesOn(port)
    lines.sendBreak(300)
    await until(() => waits.length === 1)
    assert.deepEqual(waits, [300])
    assert.equal(port.has.brk, true)
    release()
    await until(() => !port.has.brk)
})
