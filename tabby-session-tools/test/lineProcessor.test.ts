import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { LineProcessor } from '../src/processing/lineProcessor'
import { compileHighlightRule } from '../src/processing/highlight'

function setup (options: ConstructorParameters<typeof LineProcessor>[0]) {
    mock.timers.enable({ apis: ['setTimeout'] })
    const out: string[] = []
    const processor = new LineProcessor({ flushDelay: 10, ...options }, text => out.push(text))
    return {
        processor,
        text: () => out.join(''),
        async wait () {
            await mock.timers.tick(20)
        },
        done () {
            mock.timers.reset()
        },
    }
}

const PREFIX = { linePrefix: () => '[T] ' }
const UPPER = { transformLine: (line: string) => line.toUpperCase() }

test('puts the prefix on finished lines and leaves unfinished ones alone', async (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('first\nsecond')
    assert.equal(s.text(), '[T] first\n')
    await s.wait()
    assert.equal(s.text(), '[T] first\nsecond')
})

test('a line that was let through is not treated as a new line start later', async (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('pro')
    await s.wait()
    s.processor.push('mpt: ')
    await s.wait()
    s.processor.push('done\n')
    assert.equal(s.text(), 'prompt: done\n')
})

test('treats CR LF, the usual line ending, as one newline', (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('first\r\nsecond\r\n')
    assert.equal(s.text(), '[T] first\r\n[T] second\r\n')
})

test('a CR LF split across chunks is still one newline', (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('first\r')
    assert.equal(s.text(), '')
    s.processor.push('\nsecond\r')
    assert.equal(s.text(), '[T] first\r\n')
    s.processor.push('\n')
    assert.equal(s.text(), '[T] first\r\n[T] second\r\n')
})

test('a carriage return that is not followed by a line feed is written after a short delay', async (t) => {
    const s = setup(UPPER)
    t.after(s.done)
    s.processor.push('10%\r')
    await s.wait()
    assert.equal(s.text(), '10%\r')
})

test('passes carriage returns and cursor addressing through untouched', (t) => {
    const s = setup(UPPER)
    t.after(s.done)
    // the line a cursor sequence sits in is left alone as a whole; the next line is processed again
    s.processor.push('10%\r20%\r\nclear\x1b[2K\x1b[1;1Hdone\nnext\n')
    assert.equal(s.text(), '10%\r20%\r\nclear\x1b[2K\x1b[1;1Hdone\nNEXT\n')
})

test('keeps color sequences that are part of the line', (t) => {
    const s = setup({ transformLine: line => `<${line}>` })
    t.after(s.done)
    s.processor.push('\x1b[31mred\x1b[0m\ttab\n')
    assert.equal(s.text(), '<\x1b[31mred\x1b[0m\ttab>\n')
})

test('window title and other escape sequences end the line being assembled', (t) => {
    const s = setup(UPPER)
    t.after(s.done)
    s.processor.push('part\x1b]0;title\x07rest\x1b(Bmore\nnext\n')
    assert.equal(s.text(), 'part\x1b]0;title\x07rest\x1b(Bmore\nNEXT\n')
})

test('does not break an escape sequence that is split across chunks', (t) => {
    const s = setup({ transformLine: line => `<${line}>` })
    t.after(s.done)
    s.processor.push('a\x1b[')
    s.processor.push('31mb\n')
    assert.equal(s.text(), '<a\x1b[31mb>\n')
})

test('highlights keywords in whole lines', (t) => {
    const rules = [compileHighlightRule({
        enabled: true,
        pattern: 'error',
        isRegex: false,
        caseSensitive: false,
        foreground: '#ff0000',
        background: null,
        bold: false,
    })!]
    const s = setup({ transformLine: line => line.replace(/error/g, '<error>') })
    t.after(s.done)
    s.processor.push('an error occurred\n')
    assert.equal(s.text(), 'an <error> occurred\n')
})

test('lets everything through while bypassed', (t) => {
    let bypassed = false
    const s = setup({ ...UPPER, bypassed: () => bypassed })
    t.after(s.done)
    s.processor.push('one\n')
    bypassed = true
    s.processor.push('two\n')
    bypassed = false
    s.processor.push('three\n')
    assert.equal(s.text(), 'ONE\ntwo\nTHREE\n')
})

test('lets overlong lines through unchanged', (t) => {
    const s = setup({ ...UPPER, maxLineLength: 5 })
    t.after(s.done)
    s.processor.push('abcdefghij\nnext\n')
    assert.equal(s.text(), 'abcdefghij\nNEXT\n')
})

test('new settings apply right away and keep the line being assembled', (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('hel')
    s.processor.setOptions(UPPER)
    s.processor.push('lo\n')
    assert.equal(s.text(), 'HELLO\n')
})

test('release writes out what is held back', async (t) => {
    const s = setup(PREFIX)
    t.after(s.done)
    s.processor.push('held')
    assert.equal(s.processor.holding, true)
    s.processor.release()
    assert.equal(s.processor.holding, false)
    assert.equal(s.text(), 'held')
})
