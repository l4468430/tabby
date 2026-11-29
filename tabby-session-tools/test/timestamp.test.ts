import assert from 'node:assert/strict'
import { test } from 'node:test'

import { expandPercentDateTokens, formatTimestamp } from '../src/logging/timestamp'

const date = new Date(2026, 10, 29, 9, 5, 7, 123) // Nov 29 2026, 09:05:07.123 local time

test('formats with the documented tokens', () => {
    assert.equal(formatTimestamp('YYYY-MM-DD HH:mm:ss', date), '2026-11-29 09:05:07')
    assert.equal(formatTimestamp('HH:mm:ss.SSS', date), '09:05:07.123')
    assert.equal(formatTimestamp('YY/DD hh', date), '26/29 09')
})

test('leaves everything that is not a token alone', () => {
    assert.equal(formatTimestamp('[YYYY/MM/DD] at HH:mm', date), '[2026/11/29] at 09:05')
    assert.equal(formatTimestamp('100%', date), '100%')
})

test('accepts the Xshell-style tokens', () => {
    assert.equal(formatTimestamp('%Y-%m-%d %H:%M:%S', date), '2026-11-29 09:05:07')
    assert.equal(formatTimestamp('%%Y', date), '%Y')
})

test('expandPercentDateTokens never touches plain letters', () => {
    assert.equal(expandPercentDateTokens('SSH_LOG', date), 'SSH_LOG')
    assert.equal(expandPercentDateTokens('log_%Y%m%d_%H%M%S', date), 'log_20261129_090507')
})
