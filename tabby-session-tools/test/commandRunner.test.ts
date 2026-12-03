import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandRunnerHost, startRunCommand, startWaitFor } from '../src/ai/commandRunner'
import { OutputRingBuffer } from '../src/ai/outputRingBuffer'

interface Scheduled {
    id: number
    at: number
    cb: () => void
}

function fakeHost () {
    let clock = 5000
    let nextId = 1
    let timers: Scheduled[] = []
    const ring = new OutputRingBuffer()
    const sent: string[] = []
    const env = { open: true, altScreen: false, lastOutputAt: 1000 }

    const host: CommandRunnerHost = {
        isOpen: () => env.open,
        isAlternateScreen: () => env.altScreen,
        lastOutputAt: () => env.lastOutputAt,
        ring,
        send: payload => { sent.push(payload) },
        now: () => clock,
        setTimer: (cb, ms) => {
            const id = nextId++
            timers.push({ id, at: clock + ms, cb })
            return id
        },
        clearTimer: handle => { timers = timers.filter(t => t.id !== handle) },
    }
    const pushOutput = (text: string) => {
        ring.append(text)
        env.lastOutputAt = clock
    }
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
    return { host, ring, sent, env, pushOutput, advance }
}

test('startRunCommand sends command, waits for output to settle, and returns only new output', async () => {
    const h = fakeHost()
    h.pushOutput('old output\n')

    const handle = startRunCommand(h.host, { command: 'echo hello', quietMs: 300, timeoutMs: 5000 })
    assert.deepEqual(h.sent, ['echo hello\r'])

    h.advance(100)
    h.pushOutput('echo hello\nhello\n$ ')
    h.advance(250)
    // still waiting for 300ms quiet window
    h.advance(100)
    const result = await handle.promise
    assert.equal(result.status, 'settled')
    assert.equal(result.output, 'echo hello\nhello\n$ ')
    assert.equal(result.truncated, false)
})

test('startRunCommand refuses alternate screen, handles timeout, disconnect, and manual abort', async () => {
    const h = fakeHost()
    h.env.altScreen = true
    const alt = await startRunCommand(h.host, { command: 'ls' }).promise
    assert.equal(alt.status, 'alt_screen')
    assert.equal(h.sent.length, 0)

    h.env.altScreen = false
    const noisy = startRunCommand(h.host, { command: 'tail -f', quietMs: 400, timeoutMs: 1000 })
    for (let i = 0; i < 6; i++) {
        h.advance(200)
        h.pushOutput(`tick ${i}\n`)
    }
    const timedOut = await noisy.promise
    assert.equal(timedOut.status, 'timeout')
    assert.match(timedOut.output, /tick 0/)

    const ab = startRunCommand(h.host, { command: 'sleep 99', quietMs: 500, timeoutMs: 10000 })
    h.advance(100)
    ab.abort()
    assert.equal((await ab.promise).status, 'aborted')

    const dc = startRunCommand(h.host, { command: 'reboot', quietMs: 500, timeoutMs: 10000 })
    h.advance(100)
    h.env.open = false
    h.advance(100)
    assert.equal((await dc.promise).status, 'disconnected')
})

test('startWaitFor resolves when output matches regex and supports timeout/abort', async () => {
    const h = fakeHost()
    const w = startWaitFor(h.host, { pattern: 'login:\\s*$', isRegex: true, timeoutMs: 2000 })
    h.advance(200)
    h.pushOutput('Booting kernel...\n')
    h.advance(200)
    h.pushOutput('board login: ')
    h.advance(100)
    const res = await w.promise
    assert.equal(res.status, 'matched')
    assert.equal(res.match, 'login: ')

    const w2 = startWaitFor(h.host, { pattern: 'NEVER', timeoutMs: 600 })
    h.advance(700)
    assert.equal((await w2.promise).status, 'timeout')
})
