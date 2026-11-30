import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { ClosablePort, closeSerialPort } from '../src/closePort'

interface FakePort extends ClosablePort {
    isOpen: boolean
    closeCalls: number
}

/** A port that is open, and closes the way `options` says once close() is called */
function fakePort (options: { closeAfterMs?: number, neverCloses?: boolean, throwsOnClose?: boolean } = {}): FakePort {
    const port: FakePort = {
        isOpen: true,
        closeCalls: 0,
        close: callback => {
            port.closeCalls++
            if (options.throwsOnClose) {
                throw new Error('Port is closing')
            }
            if (!options.neverCloses) {
                setTimeout(() => {
                    port.isOpen = false
                    callback()
                }, options.closeAfterMs ?? 30)
            }
        },
    }
    return port
}

/** Whether the promise has settled, for checks made while it is still pending */
function track (promise: Promise<unknown>): { settled: boolean } {
    const state = { settled: false }
    promise.then(() => { state.settled = true }, () => { state.settled = true })
    return state
}

/** Lets promise callbacks run; setImmediate is not among the mocked timers */
function flush (): Promise<void> {
    return new Promise(resolve => setImmediate(resolve))
}

test('a port that is missing, or not open, needs no closing', async () => {
    let closeCalls = 0
    const closedPort: ClosablePort = { isOpen: false, close: () => { closeCalls++ } }
    await Promise.all([closeSerialPort(null), closeSerialPort(undefined), closeSerialPort(closedPort)])
    assert.equal(closeCalls, 0)
})

test('resolves once the port reports being closed, and not before', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const port = fakePort({ closeAfterMs: 30 })
        const state = track(closeSerialPort(port))
        await flush()
        assert.equal(port.closeCalls, 1)
        assert.equal(state.settled, false, 'close() only starts closing the port')
        mock.timers.tick(30)
        await flush()
        assert.equal(state.settled, true)
        assert.equal(port.isOpen, false)
    } finally {
        mock.timers.reset()
    }
})

test('gives up on a port that never reports being closed after the timeout', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const state = track(closeSerialPort(fakePort({ neverCloses: true }), 500))
        mock.timers.tick(499)
        await flush()
        assert.equal(state.settled, false)
        mock.timers.tick(1)
        await flush()
        assert.equal(state.settled, true)
    } finally {
        mock.timers.reset()
    }
})

test('waits for up to two seconds by default', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const state = track(closeSerialPort(fakePort({ neverCloses: true })))
        mock.timers.tick(1999)
        await flush()
        assert.equal(state.settled, false)
        mock.timers.tick(1)
        await flush()
        assert.equal(state.settled, true)
    } finally {
        mock.timers.reset()
    }
})

test('resolves all the same when close() throws', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const state = track(closeSerialPort(fakePort({ throwsOnClose: true })))
        await flush()
        assert.equal(state.settled, true)
    } finally {
        mock.timers.reset()
    }
})

test('hands close() a callback, so that a failed close is reported there and not as an error event', () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        let received: unknown = undefined
        closeSerialPort({ isOpen: true, close: callback => { received = callback } })
        assert.equal(typeof received, 'function')
    } finally {
        mock.timers.reset()
    }
})
