import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AnsiStripper } from '../src/logging/ansiStripper'

test('removes color and attribute sequences', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1b[01;32muser\x1b[00m:\x1b[38;2;10;20;30mtext\x1b[0m'), 'user:text')
})

test('removes window title sequences, whether ended by BEL or by ST', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1b]0;my title\x07after\x1b]2;other\x1b\\!'), 'after!')
})

test('removes cursor movement, erasing and other escape sequences', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1b[2A\x1b[1;1H\x1b[2K\x1b(B\x1b7\x1bMabc'), 'abc')
})

test('removes DCS sequences', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1bP+q544e\x1b\\x'), 'x')
})

test('survives escape sequences split across chunks', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1b'), '')
    assert.equal(stripper.push('['), '')
    assert.equal(stripper.push('31'), '')
    assert.equal(stripper.push('mred\x1b'), 'red')
    assert.equal(stripper.push(']0;ti'), '')
    assert.equal(stripper.push('tle\x07ok'), 'ok')
})

test('decodes multi-byte characters split across chunks', () => {
    const bytes = Buffer.from('中文')
    const stripper = new AnsiStripper()
    let text = stripper.push(bytes.subarray(0, 2))
    assert.equal(text, '')
    text += stripper.push(bytes.subarray(2, 5))
    text += stripper.push(bytes.subarray(5))
    text += stripper.flush()
    assert.equal(text, '中文')
})

test('keeps the control characters a log needs and drops the rest', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('a\rb\nc\td\be\x07f\x00g'), 'a\rb\nc\td\befg')
})

test('still executes a newline that is embedded in a sequence', () => {
    const stripper = new AnsiStripper()
    assert.equal(stripper.push('\x1b[\n31mx\x1b[0m'), '\nx')
})
