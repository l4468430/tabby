import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LoginScriptProcessor } from '../src/middleware/loginScriptProcessing'

const logger = { info () {}, debug () {}, warn () {}, error () {} } as any

/** Collects what a processor sends to the session */
function sent (processor: LoginScriptProcessor): string[] {
    const lines: string[] = []
    processor.outputToSession$.subscribe(data => lines.push(data.toString()))
    return lines
}

test('finds expected text that the stream split across two chunks', () => {
    const processor = new LoginScriptProcessor(logger, { scripts: [{ expect: 'Login:', send: 'admin' }] })
    const lines = sent(processor)
    processor.feedFromSession(Buffer.from('Welcome to the devi'))
    processor.feedFromSession(Buffer.from('ce\r\nLogin: '))
    assert.deepEqual(lines, ['admin\n'])
})

test('waits for each expected text in order, and does not match the same text twice', () => {
    const processor = new LoginScriptProcessor(logger, {
        scripts: [
            { expect: 'Login:', send: 'admin' },
            { expect: 'Password:', send: 'secret' },
            { expect: '>', send: 'enable' },
        ],
    })
    const lines = sent(processor)
    processor.feedFromSession(Buffer.from('Login: '))
    assert.deepEqual(lines, ['admin\n'])
    // "Password:" has not appeared yet: the third script does not run on an old ">" from before
    processor.feedFromSession(Buffer.from('x > y\r\nPassword: '))
    assert.deepEqual(lines, ['admin\n', 'secret\n'])
    processor.feedFromSession(Buffer.from('\r\nrouter> '))
    assert.deepEqual(lines, ['admin\n', 'secret\n', 'enable\n'])
    // a second prompt does not send again
    processor.feedFromSession(Buffer.from('router> '))
    assert.equal(lines.length, 3)
})

test('an optional script is skipped only when a later one matches', () => {
    const processor = new LoginScriptProcessor(logger, {
        scripts: [
            { expect: 'Press any key', send: ' ', optional: true },
            { expect: 'Login:', send: 'admin' },
        ],
    })
    const lines = sent(processor)
    processor.feedFromSession(Buffer.from('Starting...\r\n'))
    // not matched, but not dropped either: the first chunk alone does not decide
    assert.deepEqual(lines, [])
    processor.feedFromSession(Buffer.from('Login: '))
    assert.deepEqual(lines, ['admin\n'])
})

test('a delay holds the line back, and regular expressions get the whole recent output', () => {
    const processor = new LoginScriptProcessor(logger, {
        scripts: [{ expect: 'ready in \\d+ms', send: 'go', isRegex: true, delayMs: 150 }],
    })
    const lines = sent(processor)
    processor.feedFromSession(Buffer.from('booting, ready in 42'))
    assert.deepEqual(lines, [])
    processor.feedFromSession(Buffer.from('ms\r\n'))
    assert.deepEqual(lines, [])
    return new Promise<void>(resolve => {
        setTimeout(() => {
            assert.deepEqual(lines, ['go\n'])
            resolve()
        }, 250)
    })
})

test('scripts without expected text go out on request, in order, and stop at the first one that waits', () => {
    const processor = new LoginScriptProcessor(logger, {
        scripts: [{ expect: '', send: 'echo first' }, { expect: '', send: 'echo second' }, { expect: 'Login:', send: 'admin' }, { expect: '', send: 'late' }],
    })
    const lines = sent(processor)
    processor.executeUnconditionalScripts()
    assert.deepEqual(lines, ['echo first\n', 'echo second\n'])
    processor.feedFromSession(Buffer.from('Login: '))
    assert.deepEqual(lines, ['echo first\n', 'echo second\n', 'admin\n'])
    processor.executeUnconditionalScripts()
    assert.deepEqual(lines, ['echo first\n', 'echo second\n', 'admin\n', 'late\n'])
})
