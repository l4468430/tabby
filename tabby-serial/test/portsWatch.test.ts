import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import type { SerialPortInfo } from '../src/api'
import { samePorts, watchPorts } from '../src/portsWatch'

const port = (name: string, description?: string): SerialPortInfo => ({ name, description })

/** What a tick leaves to do, done: the looking out for the ports awaits promises only */
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** What `list` is to answer, one promise a call, each let go by hand: a look can be held while a tick goes by */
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

describe('watchPorts', () => {
    it('gives what is found at once, and again whenever it is not what was found before', async () => {
        mock.timers.enable({ apis: ['setInterval'] })
        try {
            let found = [port('COM1')]
            const told: SerialPortInfo[][] = []
            const stop = watchPorts(async () => found, 1000, ports => told.push(ports))
            await settle()
            assert.deepEqual(told, [[port('COM1')]], 'what is found at once is given at once')

            // the same ports: nothing is said
            mock.timers.tick(1000)
            await settle()
            assert.equal(told.length, 1)

            // a device plugged in
            found = [port('COM1'), port('COM11', 'Prolific')]
            mock.timers.tick(1000)
            await settle()
            assert.deepEqual(told[1], [port('COM1'), port('COM11', 'Prolific')])

            // and unplugged
            found = [port('COM1')]
            mock.timers.tick(1000)
            await settle()
            assert.deepEqual(told[2], [port('COM1')])
            assert.equal(told.length, 3)

            // nobody looks any more: nothing is looked for
            stop()
            found = [port('COM1'), port('COM3')]
            mock.timers.tick(5000)
            await settle()
            assert.equal(told.length, 3)
        } finally {
            mock.timers.reset()
        }
    })

    it('does not begin a look while one is still going on, and looks again at the tick after', async () => {
        mock.timers.enable({ apis: ['setInterval'] })
        try {
            const held = heldLists()
            const told: SerialPortInfo[][] = []
            const stop = watchPorts(held.list, 1000, ports => told.push(ports))
            assert.equal(held.looks(), 1, 'the first look begins at once')

            // two ticks go by with the first look still going on
            mock.timers.tick(2000)
            assert.equal(held.looks(), 1)
            held.letGo([port('COM1')])
            await settle()
            assert.deepEqual(told, [[port('COM1')]])

            mock.timers.tick(1000)
            assert.equal(held.looks(), 2, 'the tick after looks again')
            held.letGo([port('COM1'), port('COM11')])
            await settle()
            assert.deepEqual(told[1], [port('COM1'), port('COM11')])
            stop()
        } finally {
            mock.timers.reset()
        }
    })

    it('says nothing of a look that ends after the looking was stopped', async () => {
        mock.timers.enable({ apis: ['setInterval'] })
        try {
            const held = heldLists()
            const told: SerialPortInfo[][] = []
            const stop = watchPorts(held.list, 1000, ports => told.push(ports))
            stop()
            held.letGo([port('COM1')])
            await settle()
            assert.deepEqual(told, [])
            mock.timers.tick(3000)
            assert.equal(held.looks(), 1)
        } finally {
            mock.timers.reset()
        }
    })

    it('takes a look that found nothing as no change, and says what the next look finds', async () => {
        mock.timers.enable({ apis: ['setInterval'] })
        try {
            let none = true
            const told: SerialPortInfo[][] = []
            const stop = watchPorts(async () => {
                if (none) {
                    throw new Error('the ports could not be listed')
                }
                return [port('COM11')]
            }, 1000, ports => told.push(ports))
            await settle()
            assert.deepEqual(told, [])

            none = false
            mock.timers.tick(1000)
            await settle()
            assert.deepEqual(told, [[port('COM11')]])
            stop()
        } finally {
            mock.timers.reset()
        }
    })
})
