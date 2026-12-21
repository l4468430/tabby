import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import type { SerialPortInfo } from '../src/api'
import { foundPorts, samePorts } from '../src/portsWatch'

const port = (name: string, description?: string): SerialPortInfo => ({ name, description })

/** What a tick leaves to do, done: the looking out for the ports awaits promises only */
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** What `list` is to answer, one promise a call, each let go by hand: a look can be held while another asking comes */
function heldLists (): { list: () => Promise<SerialPortInfo[]>, looks: () => number, letGo: (ports: SerialPortInfo[]) => void } {
    let calls = 0
    let pending: ((ports: SerialPortInfo[]) => void) | null = null
    return {
        list: () => {
            calls++
            return new Promise(resolve => { pending = resolve })
        },
        looks: () => calls,
        letGo: ports => {
            const letGo = pending
            pending = null
            letGo?.(ports)
        },
    }
}

describe('samePorts', () => {
    it('is so for the same ports, told the same way, in the same order', () => {
        assert.ok(samePorts([], []))
        assert.ok(samePorts([port('COM1'), port('COM11', 'Prolific')], [port('COM1'), port('COM11', 'Prolific')]))
    })

    it('is not so for a port more or less, a port told another way, or another order', () => {
        const ports = [port('COM1'), port('COM11', 'Prolific')]
        assert.ok(!samePorts(ports, [port('COM1'), port('COM11', 'Prolific'), port('COM23')]))
        assert.ok(!samePorts(ports, [port('COM1')]))
        assert.ok(!samePorts(ports, [port('COM1'), port('COM11')]))
        assert.ok(!samePorts(ports, [port('COM11', 'Prolific'), port('COM1')]))
    })
})

/** The clock of the finding, begun at zero and moved on by hand: what was found ages */
function clock (): { advance: (ms: number) => void } {
    mock.timers.enable({ apis: ['Date'], now: 0 })
    return { advance: ms => { mock.timers.tick(ms) } }
}

/** Asked of nothing, for where the tests do not read what is said of the findings */
const sayNothing = (): void => { /* nothing is said here */ }

describe('foundPorts', () => {
    it('keeps what a look found, and gives it at once, with no look, to whoever asks for the ports as they are known', async () => {
        const held = heldLists()
        const finding = foundPorts(held.list, sayNothing)
        assert.equal(finding.last, null, 'nothing is found before a look')
        const looking = finding.look()
        held.letGo([port('COM1'), port('COM11', 'Prolific')])
        assert.deepEqual(await looking, [port('COM1'), port('COM11', 'Prolific')])
        assert.deepEqual(finding.last, [port('COM1'), port('COM11', 'Prolific')])

        const asking = finding.known(2000)
        assert.equal(held.looks(), 1, 'nothing was found longer ago than asked for: no look')
        assert.deepEqual(await asking, [port('COM1'), port('COM11', 'Prolific')])
    })

    it('asks a look going on once, whoever asks while it does', async () => {
        const held = heldLists()
        const finding = foundPorts(held.list, sayNothing)
        const first = finding.look()
        const second = finding.look()
        // nothing found yet: this one waits for the look going on
        const third = finding.known(2000)
        assert.equal(held.looks(), 1)
        held.letGo([port('COM1')])
        assert.deepEqual(await first, [port('COM1')])
        assert.deepEqual(await second, [port('COM1')])
        assert.deepEqual(await third, [port('COM1')])

        // the next asking looks again
        const next = finding.look()
        assert.equal(held.looks(), 2)
        held.letGo([port('COM1'), port('COM11')])
        assert.deepEqual(await next, [port('COM1'), port('COM11')])
    })

    it('says a finding that is not what was known, the first one included, and says nothing where it is the same', async () => {
        let found = [port('COM1')]
        const told: SerialPortInfo[][] = []
        const finding = foundPorts(async () => found, ports => told.push(ports))
        await finding.look()
        assert.deepEqual(told, [[port('COM1')]], 'the first finding is told')

        await finding.look()
        assert.equal(told.length, 1, 'the same ports: nothing is said')

        // a device plugged in
        found = [port('COM1'), port('COM11', 'Prolific')]
        await finding.look()
        assert.deepEqual(told[1], [port('COM1'), port('COM11', 'Prolific')])

        // and unplugged
        found = [port('COM1')]
        await finding.look()
        assert.deepEqual(told[2], [port('COM1')])
        assert.equal(told.length, 3)
    })

    it('tells of a finding once it is what is known: told of it, one asking for the ports as they are known is given them', async () => {
        let found = [port('COM1')]
        // each telling: the asking for the ports as they are known, made as one is told
        const asked: Promise<SerialPortInfo[]>[] = []
        const finding = foundPorts(async () => found, () => { asked.push(finding.known(2000)) })
        await finding.look()
        found = [port('COM1'), port('COM3')]
        await finding.look()
        assert.deepEqual(await Promise.all(asked), [[port('COM1')], [port('COM1'), port('COM3')]])
    })

    it('gives what was found as it is while it is as old as asked for at most, and looks again once it is older', async () => {
        const time = clock()
        try {
            let found = [port('COM1')]
            const held = heldLists()
            const told: SerialPortInfo[][] = []
            const finding = foundPorts(held.list, ports => told.push(ports))
            const looking = finding.look()
            held.letGo(found)
            await looking

            time.advance(1000)
            assert.deepEqual(await finding.known(2000), [port('COM1')])
            assert.equal(held.looks(), 1, 'found a second ago, asked for as known for two: no look')

            // three seconds after the finding: given as it was, and looked for again meanwhile
            time.advance(2000)
            found = [port('COM1'), port('COM3')]
            const asking = finding.known(2000)
            assert.deepEqual(await asking, [port('COM1')], 'what was found is given before the new look is done')
            assert.equal(held.looks(), 2, 'and looked for again meanwhile')
            assert.deepEqual(finding.last, [port('COM1')], 'and is what is known until the look is done')

            held.letGo(found)
            await settle()
            assert.deepEqual(finding.last, [port('COM1'), port('COM3')])
            assert.deepEqual(told, [[port('COM1')], [port('COM1'), port('COM3')]])
        } finally {
            mock.timers.reset()
        }
    })

    it('throws what a look throws to everyone asking, keeps what was known, and looks again when asked again', async () => {
        const time = clock()
        try {
            let none = false
            const finding = foundPorts(async () => {
                if (none) {
                    throw new Error('the ports could not be listed')
                }
                return [port('COM1')]
            }, sayNothing)
            await finding.look()
            none = true
            const first = finding.look()
            const second = finding.look()
            await assert.rejects(first, /could not be listed/)
            await assert.rejects(second, /could not be listed/)
            assert.deepEqual(finding.last, [port('COM1')], 'what was known is kept')

            // the look asked for meanwhile throws to nobody: what was known is given
            time.advance(3000)
            assert.deepEqual(await finding.known(2000), [port('COM1')])
            await settle()

            none = false
            assert.deepEqual(await finding.look(), [port('COM1')], 'a look that found nothing is not the last one')
        } finally {
            mock.timers.reset()
        }
    })

    it('looks again after a list that threw on the spot', async () => {
        let throws = true
        const finding = foundPorts(() => {
            if (throws) {
                throw new Error('thrown on the spot')
            }
            return Promise.resolve([port('COM1')])
        }, sayNothing)
        await assert.rejects(finding.look(), /on the spot/)
        throws = false
        assert.deepEqual(await finding.look(), [port('COM1')])
    })
})
