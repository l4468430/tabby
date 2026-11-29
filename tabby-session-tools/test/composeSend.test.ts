import assert from 'node:assert/strict'
import { test } from 'node:test'

import { composeDelays, composePayloads } from '../src/compose/composeSend'

test('a single line is sent as it is, ended with a carriage return, either way', () => {
    assert.deepEqual(composePayloads('ls -la', false), ['ls -la\r'])
    assert.deepEqual(composePayloads('ls -la', true), ['ls -la\r'])
})

test('several lines go out as a whole, or one write per line when asked to', () => {
    assert.deepEqual(composePayloads('cd /tmp\nls\npwd', false), ['cd /tmp\rls\rpwd\r'])
    assert.deepEqual(composePayloads('cd /tmp\nls\npwd', true), ['cd /tmp\r', 'ls\r', 'pwd\r'])
})

test('line endings of any kind are understood, and blank lines are dropped only line by line', () => {
    assert.deepEqual(composePayloads('a\r\nb\rc\n', false), ['a\rb\rc\r\r'])
    assert.deepEqual(composePayloads('a\r\n\r\nb\n\n', true), ['a\r', 'b\r'])
})

test('pauses grow between lines and are ignored for a text sent as a whole', () => {
    assert.deepEqual(composeDelays(composePayloads('a\nb\nc', true), true, 100), [0, 100, 200])
    assert.deepEqual(composeDelays(composePayloads('a\nb\nc', false), false, 100), [0])
    assert.deepEqual(composeDelays(composePayloads('a\nb', true), true, -5), [0, 0])
    assert.deepEqual(composeDelays(composePayloads('a\nb', true), true, Number.NaN), [0, 0])
})
