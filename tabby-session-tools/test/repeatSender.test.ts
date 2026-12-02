import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    DEFAULT_REPEAT_QUIET_MS,
    MIN_REPEAT_INTERVAL_MS,
    RepeatSendConfig,
    RepeatSender,
    RepeatSenderHost,
    RepeatSendState,
} from '../src/repeat/repeatSender'

interface Scheduled {
    id: number
    at: number
    cb: () => void
}

function fakeHarness (overrides: Partial<RepeatSendConfig> = {}) {
    let clock = 10_000
    let nextId = 1
    let timers: Scheduled[] = []
    const sent: { at: number, payload: string }[] = []
    const states: RepeatSendState[] = []
    const env = {
        open: true,
        altScreen: false,
        lastOutput: 0,
    }
    const host: RepeatSenderHost = {
        isOpen: () => env.open,
        isAlternateScreen: () => env.altScreen,
        lastOutputAt: () => env.lastOutput,
        send: payload => { sent.push({ at: clock, payload }) },
        now: () => clock,
        setTimer: (cb, delayMs) => {
            const id = nextId++
            timers.push({ id, at: clock + delayMs, cb })
            return id
        },
        clearTimer: handle => {
            timers = timers.filter(item => item.id !== handle)
        },
        onStateChange: state => { states.push(state) },
    }
    const config: RepeatSendConfig = {
        text: 'uptime',
        label: 'Uptime',
        intervalMs: 1000,
        maxRuns: 0,
        sendImmediately: true,
        waitForQuiet: true,
        quietMs: DEFAULT_REPEAT_QUIET_MS,
        addNewLine: true,
        lineByLine: false,
        lineDelayMs: 200,
        ...overrides,
    }
    const sender = new RepeatSender(config, host)
    const advance = (ms: number) => {
        const target = clock + ms
        while (true) {
            timers.sort((a, b) => a.at - b.at || a.id - b.id)
            const next = timers.at(0)
            if (!next || next.at > target) {
                break
            }
            timers.shift()
            clock = next.at
            next.cb()
        }
        clock = target
    }
    return { sender, sent, states, env, advance, clock: () => clock, pendingTimers: () => timers.length }
}

test('sends immediately and stops automatically after maxRuns', () => {
    const h = fakeHarness({ intervalMs: 1000, maxRuns: 3, sendImmediately: true })
    h.sender.start()
    assert.deepEqual(h.sent, [{ at: 10_000, payload: 'uptime\r' }])
    assert.equal(h.sender.state.running, true)
    assert.equal(h.sender.state.sentCount, 1)

    h.advance(1000)
    assert.equal(h.sent.length, 2)
    h.advance(1000)
    assert.equal(h.sent.length, 3)
    assert.equal(h.sender.state.running, false)
    assert.equal(h.sender.state.stopReason, 'completed')
    assert.equal(h.pendingTimers(), 0)

    h.advance(5000)
    assert.equal(h.sent.length, 3)
})

test('waits one full interval before first send when sendImmediately is false, and enforces minimum interval', () => {
    const h = fakeHarness({ intervalMs: 50, maxRuns: 2, sendImmediately: false })
    assert.equal(h.sender.state.intervalMs, MIN_REPEAT_INTERVAL_MS)
    h.sender.start()
    assert.equal(h.sent.length, 0)
    h.advance(MIN_REPEAT_INTERVAL_MS - 1)
    assert.equal(h.sent.length, 0)
    h.advance(1)
    assert.equal(h.sent.length, 1)
    h.advance(MIN_REPEAT_INTERVAL_MS)
    assert.equal(h.sent.length, 2)
    assert.equal(h.sender.state.running, false)
})

test('defers sending while session output is active, then sends once quiet', () => {
    const h = fakeHarness({ intervalMs: 1000, quietMs: 500, waitForQuiet: true, sendImmediately: false })
    h.sender.start()
    h.advance(900)
    // output arrived 100ms before the tick
    h.env.lastOutput = h.clock()
    h.advance(100)
    assert.equal(h.sent.length, 0)
    assert.equal(h.sender.state.waiting, 'output')

    // still noisy after 200ms
    h.advance(200)
    h.env.lastOutput = h.clock()
    h.advance(250)
    assert.equal(h.sent.length, 0)
    assert.equal(h.sender.state.waiting, 'output')

    // quiet for 500ms now
    h.advance(250)
    assert.equal(h.sent.length, 1)
    assert.equal(h.sender.state.waiting, 'none')
})

test('defers while an alternate-screen app is open and resumes when it exits', () => {
    const h = fakeHarness({ intervalMs: 1000, sendImmediately: true })
    h.env.altScreen = true
    h.sender.start()
    assert.equal(h.sent.length, 0)
    assert.equal(h.sender.state.waiting, 'alternate-screen')

    h.advance(1000)
    assert.equal(h.sent.length, 0)

    h.env.altScreen = false
    h.advance(500)
    assert.equal(h.sent.length, 1)
    assert.equal(h.sender.state.waiting, 'none')
})

test('multi-line round spaces lines, does not overlap next round, and stop cancels remaining lines', () => {
    const h = fakeHarness({
        text: 'line1\nline2\nline3',
        intervalMs: 1000,
        lineByLine: true,
        lineDelayMs: 300,
        sendImmediately: true,
    })
    h.sender.start()
    assert.deepEqual(h.sent, [{ at: 10_000, payload: 'line1\r' }])
    assert.equal(h.sender.state.sentCount, 0)

    h.advance(300)
    assert.deepEqual(h.sent.map(x => x.payload), ['line1\r', 'line2\r'])
    h.advance(300)
    assert.deepEqual(h.sent.map(x => x.payload), ['line1\r', 'line2\r', 'line3\r'])
    assert.equal(h.sender.state.sentCount, 1)

    // next round starts 1000ms AFTER line3 finished (at 11_600), not 1000ms after line1
    h.advance(999)
    assert.equal(h.sent.length, 3)
    h.advance(1)
    assert.equal(h.sent.length, 4)
    assert.equal(h.sent[3].payload, 'line1\r')

    // stop mid-round cancels line2 and line3
    h.sender.stop('manual')
    assert.equal(h.sender.state.running, false)
    assert.equal(h.sender.state.stopReason, 'manual')
    assert.equal(h.pendingTimers(), 0)
    h.advance(5000)
    assert.equal(h.sent.length, 4)
})

test('stops automatically when the session closes', () => {
    const h = fakeHarness({ intervalMs: 1000, sendImmediately: true })
    h.sender.start()
    assert.equal(h.sent.length, 1)
    h.env.open = false
    h.advance(1000)
    assert.equal(h.sent.length, 1)
    assert.equal(h.sender.state.running, false)
    assert.equal(h.sender.state.stopReason, 'disconnected')
    assert.equal(h.pendingTimers(), 0)
})

test('does not start when command produces no payloads', () => {
    const h = fakeHarness({ text: '  \n  ', lineByLine: true })
    h.sender.start()
    assert.equal(h.sender.state.running, false)
    assert.equal(h.sender.state.stopReason, 'empty')
    assert.equal(h.sent.length, 0)
})
