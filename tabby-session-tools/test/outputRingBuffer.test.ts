import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OutputRingBuffer } from '../src/ai/outputRingBuffer'

test('strips ANSI codes, indexes lines sequentially, and supports incremental readAfter', () => {
    const buf = new OutputRingBuffer()
    buf.append('\x1b[32mline 1\x1b[0m\r\nline 2\r\nC:\\> ')
    // two lines, then the prompt that is still unfinished: the third change
    assert.equal(buf.latestSeq, 3)
    assert.equal(buf.currentPartial, 'C:\\> ')

    const r1 = buf.readAfter(0)
    assert.equal(r1.fromSeq, 1)
    assert.equal(r1.nextSeq, 3)
    assert.equal(r1.text, 'line 1\nline 2\nC:\\> ')
    assert.equal(r1.hasPartial, true)
    assert.equal(r1.truncated, false)

    // the prompt typed at is the same line altered: the fourth change
    buf.append('dir\r\nfileA.txt\r\n')
    const r2 = buf.readAfter(r1.nextSeq)
    assert.equal(r2.fromSeq, 4)
    assert.equal(r2.nextSeq, 5)
    assert.equal(r2.text, 'C:\\> dir\nfileA.txt')
    assert.equal(r2.hasPartial, false)
})

test('an unfinished line that has not changed is not gone through again; altered, it is', () => {
    const buf = new OutputRingBuffer()
    buf.append('ready\nboard login: ')
    const first = buf.readAfter(0)
    assert.equal(first.text, 'ready\nboard login: ')
    // read again from where that ended: the prompt is still there, but it is nothing new
    const again = buf.readAfter(first.nextSeq)
    assert.equal(again.text, '')
    assert.equal(again.hasPartial, false)
    assert.equal(again.nextSeq, first.nextSeq)
    assert.equal(buf.lineAfter(first.nextSeq), null)
    // output that arrives on the same, still unfinished, line is new
    buf.append('yes')
    const altered = buf.readAfter(first.nextSeq)
    assert.equal(altered.text, 'board login: yes')
    assert.equal(altered.hasPartial, true)
    // and once the line is finished it is read as a line
    buf.append('\n')
    const done = buf.readAfter(altered.nextSeq)
    assert.equal(done.text, 'board login: yes')
    assert.equal(done.hasPartial, false)
    assert.equal(buf.lineAfter(0, 1)?.text, 'board login: yes')
    // the tail is a look at the end of everything, unfinished line included, whatever was read before
    assert.equal(buf.tail(5).text, 'ready\nboard login: yes')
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

test('a line is the same text however its output is cut into chunks', () => {
    // A character at a time, as a prompt is echoed while typed: each piece is a change of the
    // unfinished line, so the fifteen characters are fifteen changes
    const piecewise = new OutputRingBuffer()
    for (const ch of 'hc1600a@board# ') {
        piecewise.append(ch)
    }
    assert.equal(piecewise.currentPartial, 'hc1600a@board# ')
    assert.equal(piecewise.latestSeq, 15)
    piecewise.append('memstat\r\nheap 12\r\n')
    // then two lines, each a change
    assert.equal(piecewise.latestSeq, 17)
    assert.equal(piecewise.readAfter(0).text, 'hc1600a@board# memstat\nheap 12')
    assert.equal(piecewise.readAfter(0).hasPartial, false)

    // The same output in one piece: two lines, two changes
    const whole = new OutputRingBuffer()
    whole.append('hc1600a@board# memstat\r\nheap 12\r\n')
    assert.equal(whole.readAfter(0).text, piecewise.readAfter(0).text)
    assert.equal(whole.latestSeq, 2)

    // A carriage return ending one piece and the text that follows starting the next: the line is rewritten
    piecewise.append('10%\r')
    assert.equal(piecewise.latestSeq, 18)
    assert.equal(piecewise.currentPartial, '10%')
    piecewise.append('20%')
    assert.equal(piecewise.currentPartial, '20%')
    assert.equal(piecewise.latestSeq, 19)
    // A carriage return alone is no change
    piecewise.append('\r')
    assert.equal(piecewise.latestSeq, 19)
    piecewise.append('100%\n')
    assert.equal(piecewise.tail(2).text, 'heap 12\n100%')
    assert.equal(piecewise.latestSeq, 20)

    // A backspace starting a piece takes away the character before it; a newline in a piece of its own commits what stands
    piecewise.append('ab')
    piecewise.append('\bc\n')
    assert.equal(piecewise.lineAfter(20, 0)?.text, 'ac')
    piecewise.append('\n')
    assert.equal(piecewise.tail(2).text, 'ac\n')
    assert.equal(piecewise.tail(2).lineCount, 2)
})

test('a line longer than the longest kept is committed in pieces of that length, and one', () => {
    // The longest unfinished line kept is 16384 characters; the 16385th commits it as it stands
    const longest = 16385
    const text = 'x'.repeat(longest * 2 + 700)
    const buf = new OutputRingBuffer()
    buf.append(text)
    // two pieces committed, the rest unfinished: two changes, and a third for what is left
    assert.equal(buf.size, 2)
    assert.equal(buf.latestSeq, 3)
    assert.equal(buf.currentPartial.length, 700)
    assert.equal(buf.lineAfter(0, 0)?.text.length, longest)
    assert.equal(buf.readAfter(2).hasPartial, true)
    assert.equal(buf.readAfter(2).text, 'x'.repeat(700))

    // The same text cut where the first piece would end, ten characters short
    const cut = new OutputRingBuffer()
    cut.append(text.slice(0, longest - 10))
    assert.equal(cut.size, 0)
    assert.equal(cut.latestSeq, 1)
    cut.append(text.slice(longest - 10, longest * 2 + 100))
    assert.equal(cut.size, 2)
    assert.equal(cut.currentPartial.length, 100)
    // the first piece of the unfinished line counted one, each committed piece one, and what is left one
    assert.equal(cut.latestSeq, 4)

    // Exactly the longest length is kept unfinished until one character more comes
    const exact = new OutputRingBuffer()
    exact.append('y'.repeat(longest - 1))
    assert.equal(exact.size, 0)
    assert.equal(exact.currentPartial.length, longest - 1)
    exact.append('y')
    assert.equal(exact.size, 1)
    assert.equal(exact.currentPartial, '')
    assert.equal(exact.latestSeq, 2)
})
