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

/** Whether a promise has resolved by now, without waiting for it */
async function resolved (promise: Promise<unknown>): Promise<boolean> {
    let hit = false
    void promise.then(() => { hit = true })
    await Promise.resolve()
    return hit
}

/**
 * The promise's result, or an error when nothing settles it. The clock in these tests is turned by
 * hand, so a promise that nothing settles would be waited for for good.
 */
function within<T> (promise: Promise<T>): Promise<T> {
    return Promise.race([promise, new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('nothing settled the command')), 2000).unref()
    })])
}

// A terminal that echoes prints what was typed at the end of the prompt line, so in what follows
// the prompt that is already there stays the start of the echo line.

test('a command that takes a while is not taken for finished while the prompt has not come back', async () => {
    const h = fakeHost()
    h.pushOutput('$ ')
    const handle = startRunCommand(h.host, { command: 'sleep 2; echo done', quietMs: 300, timeoutMs: 8000 })
    // the echo comes at once, then nothing for two seconds
    h.advance(50)
    h.pushOutput('sleep 2; echo done\r\n')
    h.advance(1500)
    assert.equal(await resolved(handle.promise), false, 'output at rest is not the end when the prompt is known')
    h.advance(1600)
    assert.equal(await resolved(handle.promise), false)
    h.pushOutput('done\r\n$ ')
    h.advance(250)
    const result = await within(handle.promise)
    assert.equal(result.status, 'settled')
    assert.equal(result.settledBy, 'prompt')
    // the prompt at the end belongs to what comes next
    assert.equal(result.output, '$ sleep 2; echo done\ndone')
})

test('a command that prints nothing is over as soon as the prompt is back, without waiting for a pause', async () => {
    const h = fakeHost()
    h.pushOutput('hc1600a@board:~# ')
    const handle = startRunCommand(h.host, { command: 'cd /tmp' })
    h.advance(50)
    h.pushOutput('cd /tmp\r\nhc1600a@board:~# ')
    // quietMs is 600 here; the prompt alone ends it after 150
    h.advance(250)
    const result = await within(handle.promise)
    assert.equal(result.status, 'settled')
    assert.equal(result.settledBy, 'prompt')
    assert.equal(result.output, 'hc1600a@board:~# cd /tmp')
})

test('output that gets in ahead of the echo takes the prompt with it: the prompt is not known, and output at rest is the end', async () => {
    const h = fakeHost()
    h.pushOutput('$ ')
    const handle = startRunCommand(h.host, { command: 'ls', quietMs: 300 })
    h.advance(50)
    // the kernel message lands on the prompt line before the terminal echoes the command
    h.pushOutput('message from the kernel\r\nls\r\nfile\r\n')
    h.advance(350)
    const result = await within(handle.promise)
    assert.equal(result.settledBy, 'quiet')
    assert.equal(result.output, '$ message from the kernel\nls\nfile')
})

test('a command that does not end its echo line, a shell putting an earlier command after the cursor, still gives the prompt', async () => {
    const h = fakeHost()
    h.pushOutput('C:\\Users\\me>')
    const handle = startRunCommand(h.host, { command: 'ping -n 2 127.0.0.1 >nul & echo RAW_DONE', quietMs: 300 })
    h.advance(50)
    // clink in cmd colours what was typed and shows "ping" after the cursor, on the same line
    h.pushOutput('ping -n 2 127.0.0.1 >nul & echo RAW_DONEping\r\n\r\n')
    h.advance(1200)
    assert.equal(await resolved(handle.promise), false)
    h.pushOutput('\r\nRAW_DONE\r\n\r\n\rC:\\Users\\me>')
    h.advance(250)
    const result = await within(handle.promise)
    assert.equal(result.settledBy, 'prompt')
    // the prompt at the end is left out; the blank lines the shell prints after a command stay
    assert.equal(result.output, 'C:\\Users\\me>ping -n 2 127.0.0.1 >nul & echo RAW_DONEping\n\n\nRAW_DONE\n')
})

test('a line of output that does not hold the command leaves the prompt unknown, and output at rest is the end', async () => {
    const h = fakeHost()
    h.pushOutput('$ ')
    const handle = startRunCommand(h.host, { command: 'cat foo.txt', quietMs: 300 })
    h.advance(50)
    // a shell that does not echo what it is typed: the first line is output
    h.pushOutput('first line of the file\r\nlast line of the file\r\n')
    h.advance(350)
    const result = await within(handle.promise)
    assert.equal(result.settledBy, 'quiet')
    assert.equal(result.output, '$ first line of the file\nlast line of the file')
})

test('where nothing is echoed, output that comes to rest is the end, and the wait for it to begin is firstOutputMs', async () => {
    const h = fakeHost()
    // a device that answers late: well past the old limit of 1.2 seconds
    const slow = startRunCommand(h.host, { command: 'AT+CSQ', firstOutputMs: 2000, quietMs: 300, timeoutMs: 5000 })
    h.advance(1200)
    assert.equal(await resolved(slow.promise), false)
    h.pushOutput('+CSQ: 20,99\r\n\r\nOK\r\n')
    h.advance(350)
    const answered = await within(slow.promise)
    assert.equal(answered.status, 'settled')
    assert.equal(answered.settledBy, 'quiet')
    assert.equal(answered.output, '+CSQ: 20,99\n\nOK')

    // a device that has nothing to say for a command
    const silent = startRunCommand(h.host, { command: 'ATE0', firstOutputMs: 800, timeoutMs: 5000 })
    h.advance(700)
    assert.equal(await resolved(silent.promise), false)
    h.advance(150)
    const nothing = await within(silent.promise)
    assert.equal(nothing.status, 'settled')
    assert.equal(nothing.settledBy, 'none')
    assert.equal(nothing.output, '')
})

test('a program that takes the terminal over and never gives the prompt back is given up on after firstOutputMs', async () => {
    const h = fakeHost()
    h.pushOutput('$ ')
    const handle = startRunCommand(h.host, { command: 'top', firstOutputMs: 1000, timeoutMs: 5000 })
    h.advance(50)
    h.pushOutput('top\r\nload average: 0.1\r\ntasks: 42\r\n')
    h.advance(900)
    assert.equal(await resolved(handle.promise), false)
    h.advance(150)
    const result = await within(handle.promise)
    assert.equal(result.status, 'settled')
    assert.equal(result.settledBy, 'quiet')
    assert.equal(result.output, '$ top\nload average: 0.1\ntasks: 42')
})

test('startWaitFor does not match a prompt that was there before the call, only what comes after', async () => {
    const h = fakeHost()
    h.pushOutput('board login: ')
    const stale = startWaitFor(h.host, { pattern: 'login:', timeoutMs: 600 })
    h.advance(700)
    assert.equal((await stale.promise).status, 'timeout')

    // the prompt is finished as a line before the next call, and then asked for again
    h.pushOutput('\r\n')
    const fresh = startWaitFor(h.host, { pattern: 'login:', timeoutMs: 2000 })
    h.advance(100)
    assert.equal(await resolved(fresh.promise), false)
    h.pushOutput('board login: ')
    h.advance(100)
    const res = await within(fresh.promise)
    assert.equal(res.status, 'matched')
    assert.equal(res.output, 'board login: ')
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
