import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BAUD_RATES, baudRateChoices, changePortBaudRate, parseBaudRate, type RateChanger } from '../src/baudRate'

test('a baud rate is a whole number above zero, as typed or with space around it', () => {
    assert.equal(parseBaudRate('115200'), 115200)
    assert.equal(parseBaudRate('  74880 '), 74880)
    assert.equal(parseBaudRate('1500000'), 1500000)
    // not a rate
    assert.equal(parseBaudRate(''), null)
    assert.equal(parseBaudRate('abc'), null)
    assert.equal(parseBaudRate('115200.5'), null)
    assert.equal(parseBaudRate('-1'), null)
    assert.equal(parseBaudRate('0'), null)
    assert.equal(parseBaudRate('99999999999'), null)
})

test('the list holds the known rates, least first, and the rates devices ask for that were not on it', () => {
    const rates = baudRateChoices()
    assert.deepEqual(rates, [...BAUD_RATES].sort((a, b) => a - b))
    for (const wanted of [74880, 500000, 1000000, 2000000]) {
        assert.ok(rates.includes(wanted), `${wanted} is on the list`)
    }
})

test('the rate in use is on the list when it is not a known one, and listed once when it is', () => {
    assert.deepEqual(baudRateChoices(250000).slice(0, 5), [110, 150, 300, 1200, 2400])
    assert.equal(baudRateChoices(250000).filter(x => x === 250000).length, 1)
    assert.equal(baudRateChoices(115200).filter(x => x === 115200).length, 1)
    assert.equal(baudRateChoices(null).includes(250000), false)
})

/** A port that answers a change of rate as it is told to, and keeps the rate it was left at */
function fakePort (answer: (baudRate: number) => Error | null = () => null): RateChanger & { rate: number | null; asked: number[] } {
    const port = {
        isOpen: true,
        rate: null as number | null,
        asked: [] as number[],
        update (_options: { baudRate: number }, _callback: (error: Error | null) => void): void {
            throw new Error('set in the making of the port')
        },
    }
    port.update = (options, callback) => {
        port.asked.push(options.baudRate)
        const error = answer(options.baudRate)
        if (!error) {
            port.rate = options.baudRate
        }
        // the library answers a moment later, never while the call is being made
        setTimeout(() => callback(error), 1)
    }
    return port
}

test('the rate of an open port is changed through the callback, which is how the port is told of a failure', async () => {
    const port = fakePort()
    await changePortBaudRate(port, 74880)
    assert.equal(port.rate, 74880)
    assert.deepEqual(port.asked, [74880])
})

test('a port that cannot do the rate is left at the rate it had, and the failure is handed back', async () => {
    const refused = new Error('Unimplemented baud rate')
    const port = fakePort(rate => (rate === 12345 ? refused : null))
    await changePortBaudRate(port, 115200)
    await assert.rejects(changePortBaudRate(port, 12345), refused)
    assert.equal(port.rate, 115200)
    // what the port says that is no Error is made into one
    const odd = fakePort(() => 'nope' as unknown as Error)
    await assert.rejects(changePortBaudRate(odd, 115200), /nope/)
})

test('a port that is not open cannot have its rate changed, and nothing is asked of it', async () => {
    const port = fakePort()
    port.isOpen = false
    await assert.rejects(changePortBaudRate(port, 9600), /not open/)
    assert.deepEqual(port.asked, [])
})
