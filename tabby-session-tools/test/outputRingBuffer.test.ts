import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OutputRingBuffer } from '../src/ai/outputRingBuffer'

test('strips ANSI codes, indexes lines sequentially, and supports incremental readAfter', () => {
    const buf = new OutputRingBuffer()
    buf.append('\x1b[32mline 1\x1b[0m\r\nline 2\r\nC:\\> ')
    assert.equal(buf.latestSeq, 2)
    assert.equal(buf.currentPartial, 'C:\\> ')

    const r1 = buf.readAfter(0)
    assert.equal(r1.fromSeq, 1)
    assert.equal(r1.nextSeq, 2)
    assert.equal(r1.text, 'line 1\nline 2\nC:\\> ')
    assert.equal(r1.hasPartial, true)
    assert.equal(r1.truncated, false)

    buf.append('dir\r\nfileA.txt\r\n')
    const r2 = buf.readAfter(r1.nextSeq)
    assert.equal(r2.fromSeq, 3)
    assert.equal(r2.nextSeq, 4)
    assert.equal(r2.text, 'C:\\> dir\nfileA.txt')
    assert.equal(r2.hasPartial, false)
})

test('handles backspace edits and lone CR progress-bar rewrites without bloating lines', () => {
    const buf = new OutputRingBuffer()
    buf.append('abx\bc\n10%\r50%\r100%\n')
    const res = buf.tail(10)
    assert.equal(res.text, 'abc\n100%')
})

test('evicts oldest lines when maxBytes is exceeded and preserves sequence numbers', () => {
    const buf = new OutputRingBuffer(4096)
    for (let i = 1; i <= 200; i++) {
        buf.append(`line-${i}-${'x'.repeat(80)}\n`)
    }
    assert.equal(buf.latestSeq, 200)
    assert.ok(buf.size < 200)
    const recent = buf.readAfter(198)
    assert.match(recent.text, /line-199-/)
    assert.match(recent.text, /line-200-/)
})

test('searches retained lines with context and supports regex and case sensitivity', () => {
    const buf = new OutputRingBuffer()
    buf.append('boot ok\ninit net\nERROR: eth0 link down\nretry 1\nall good\n')
    const m1 = buf.search('error:', { caseSensitive: false, contextLines: 1 })
    assert.equal(m1.length, 1)
    assert.equal(m1[0].seq, 3)
    assert.deepEqual(m1[0].context.map(x => x.text), ['init net', 'ERROR: eth0 link down', 'retry 1'])

    assert.equal(buf.search('error:', { caseSensitive: true }).length, 0)
    assert.equal(buf.search('eth\\d+ link', { isRegex: true }).length, 1)
    assert.equal(buf.search('[bad-regex', { isRegex: true }).length, 0)
})
