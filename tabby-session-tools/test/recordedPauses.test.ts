import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MacroRecorder } from '../src/quick/macroRecorder'
import { quickCommandKey } from '../src/quick/quickCommandList'
import {
    DEFAULT_QUICK_LINE_DELAY_MS,
    normalizedPauses,
    normalizeQuickCommand,
    pausesFit,
    quickCommandDelays,
    quickCommandPayloads,
} from '../src/quick/quickSend'
import { RepeatSender, RepeatSendConfig, RepeatSenderHost } from '../src/repeat/repeatSender'

// The recorder with a clock of its own, so that the pauses are known
function recorderOnClock () {
    let clock = 50_000
    const recorder = new MacroRecorder({ now: () => clock })
    const after = (ms: number) => { clock += ms }
    return { recorder, after }
}

test('the recorder notes the pause between two commands: from the Enter that sent one to the Enter that sent the next', () => {
    const { recorder, after } = recorderOnClock()
    recorder.start()
    after(7000)
    recorder.feed('ls')
    after(1200)
    assert.deepEqual(recorder.feed('\r'), ['ls'])
    after(850)
    assert.deepEqual(recorder.feed('cd /tmp\r'), ['cd /tmp'])
    after(30_000)
    assert.deepEqual(recorder.feed('pwd\r'), ['pwd'])
    const result = recorder.stop()
    assert.deepEqual(result.commands, ['ls', 'cd /tmp', 'pwd'])
    assert.deepEqual(result.pauses, [850, 30_000])
    // a single command has no pause after it
    recorder.start()
    recorder.feed('uptime\r')
    assert.deepEqual(recorder.stop().pauses, [])
})

test('the pause counts from the last command sent: an Enter on an empty line is no command, and nothing before the first', () => {
    const { recorder, after } = recorderOnClock()
    recorder.start()
    after(9000)
    assert.deepEqual(recorder.feed('\r'), [])
    after(400)
    assert.deepEqual(recorder.feed('a\r\r'), ['a'])
    after(600)
    recorder.feed('b\r')
    assert.deepEqual(recorder.stop().pauses, [600])
})

test('a recording thrown away, or started again, keeps no pauses from before', () => {
    const { recorder, after } = recorderOnClock()
    recorder.start()
    recorder.feed('a\r')
    after(500)
    recorder.feed('b\r')
    recorder.discard()
    recorder.start()
    after(1000)
    recorder.feed('c\r')
    after(250)
    recorder.feed('d\r')
    assert.deepEqual(recorder.stop().pauses, [250])
})

test('sent line by line with the pauses as recorded, each line waits for the pause that followed the line before it', () => {
    const payloads = quickCommandPayloads('a\nb\nc\nd', true, true)
    assert.deepEqual(payloads.length, 4)
    assert.deepEqual(quickCommandDelays(payloads, true, 150, [850, 30_000, 10]), [0, 850, 30_850, 30_860])
    // rounded to whole milliseconds, and never below nothing
    assert.deepEqual(quickCommandDelays(payloads, true, 150, [0.6, 1200.4, 0]), [0, 1, 1201, 1201])
})

test('pauses that are not for as many lines as the command has are not waited: the delay between lines is', () => {
    const payloads = quickCommandPayloads('a\nb\nc', true, true)
    assert.deepEqual(quickCommandDelays(payloads, true, 150, [850]), [0, 150, 300])
    assert.deepEqual(quickCommandDelays(payloads, true, 150, [850, 900, 1000]), [0, 150, 300])
    assert.deepEqual(quickCommandDelays(payloads, true, 150, undefined), [0, 150, 300])
    // nor when sent as a whole
    const whole = quickCommandPayloads('a\nb\nc', true, false)
    assert.deepEqual(quickCommandDelays(whole, false, 150, [850, 900]), [0])
    // nor what is no pause: a value that is not a number
    assert.deepEqual(quickCommandDelays(payloads, true, 150, [850, Number.NaN, 1].slice(0, 2)), [0, 150, 300])
})

test('the pauses as a command keeps them are whole milliseconds, none below nothing; anything else is not pauses', () => {
    assert.deepEqual(normalizedPauses([0, 850.6, 30_000]), [0, 851, 30_000])
    assert.deepEqual(normalizedPauses([]), [])
    assert.equal(normalizedPauses(undefined), undefined)
    assert.equal(normalizedPauses('850'), undefined)
    assert.equal(normalizedPauses([850, -1]), undefined)
    assert.equal(normalizedPauses([850, Number.POSITIVE_INFINITY]), undefined)
    assert.equal(normalizedPauses([850, '900']), undefined)
})

test('whether a command waits its recorded pauses: sent line by line, and with one pause fewer than its lines with something in them', () => {
    assert.equal(pausesFit({ command: 'a\nb\nc', lineByLine: true, linePauses: [850, 900] }), true)
    // blank lines are not sent
    assert.equal(pausesFit({ command: 'a\n\nb\r\n \nc', lineByLine: true, linePauses: [850, 900] }), true)
    assert.equal(pausesFit({ command: 'a\nb', lineByLine: true, linePauses: [850, 900] }), false)
    assert.equal(pausesFit({ command: 'a\nb\nc', lineByLine: false, linePauses: [850, 900] }), false)
    assert.equal(pausesFit({ command: 'a\nb\nc', lineByLine: true }), false)
})

test('a quick command read in keeps pauses that are pauses, and none other', () => {
    assert.deepEqual(
        normalizeQuickCommand({ command: 'a\nb', lineByLine: true, linePauses: [850.4, 900] }),
        { name: 'a', command: 'a\nb', addNewLine: true, lineByLine: true, linePauses: [850, 900] },
    )
    assert.deepEqual(
        normalizeQuickCommand({ command: 'a\nb', lineByLine: true, linePauses: [850, -1] }),
        { name: 'a', command: 'a\nb', addNewLine: true, lineByLine: true },
    )
})

test('two quick commands that differ only in their recorded pauses are told apart', () => {
    const plain = { name: 'n', command: 'a\nb', addNewLine: true, lineByLine: true }
    assert.notEqual(quickCommandKey({ ...plain, linePauses: [850] }), quickCommandKey(plain))
    assert.equal(quickCommandKey({ ...plain, linePauses: [850] }), quickCommandKey({ ...plain, linePauses: [850] }))
})

// A repeat sender on a clock of its own
function repeatHarness (pauses: number[] | undefined) {
    let clock = 10_000
    let nextId = 1
    let timers: { id: number, at: number, cb: () => void }[] = []
    const sent: { at: number, payload: string }[] = []
    const host: RepeatSenderHost = {
        isOpen: () => true,
        isAlternateScreen: () => false,
        lastOutputAt: () => 0,
        send: payload => { sent.push({ at: clock, payload }) },
        now: () => clock,
        setTimer: (cb, delayMs) => {
            const id = nextId++
            timers.push({ id, at: clock + delayMs, cb })
            return id
        },
        clearTimer: handle => { timers = timers.filter(item => item.id !== handle) },
        onStateChange: () => undefined,
    }
    const config: RepeatSendConfig = {
        text: 'a\nb\nc', label: 'L', intervalMs: 60_000, maxRuns: 1, sendImmediately: true, waitForQuiet: false,
        quietMs: 0, addNewLine: true, lineByLine: true, lineDelayMs: DEFAULT_QUICK_LINE_DELAY_MS, linePauses: pauses,
    }
    const sender = new RepeatSender(config, host)
    const advance = (ms: number) => {
        const target = clock + ms
        while (true) {
            timers.sort((x, y) => x.at - y.at || x.id - y.id)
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
    return { sender, sent, advance }
}

test('a repeated send of a command recorded with pauses waits them between its lines', () => {
    const h = repeatHarness([1000, 2500])
    h.sender.start()
    assert.deepEqual(h.sent, [{ at: 10_000, payload: 'a\r' }])
    h.advance(999)
    assert.equal(h.sent.length, 1)
    h.advance(1)
    assert.deepEqual(h.sent.at(-1), { at: 11_000, payload: 'b\r' })
    h.advance(2500)
    assert.deepEqual(h.sent.at(-1), { at: 13_500, payload: 'c\r' })
    h.sender.stop('manual')
})

test('and waits the delay between lines when the pauses are not for its lines', () => {
    const h = repeatHarness([1000])
    h.sender.start()
    h.advance(2 * DEFAULT_QUICK_LINE_DELAY_MS)
    assert.deepEqual(h.sent, [{ at: 10_000, payload: 'a\r' }, { at: 10_200, payload: 'b\r' }, { at: 10_400, payload: 'c\r' }])
    h.sender.stop('manual')
})
