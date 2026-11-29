import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatDuration } from '../src/duration'

test('the connected time reads as seconds, then minutes and seconds, then hours and minutes', () => {
    assert.equal(formatDuration(-5000), '0s')
    assert.equal(formatDuration(0), '0s')
    assert.equal(formatDuration(12_900), '12s')
    assert.equal(formatDuration(303_000), '5m 03s')
    assert.equal(formatDuration(59_999), '59s')
    assert.equal(formatDuration(3600_000), '1h 00m')
    assert.equal(formatDuration((27 * 3600 + 5 * 60 + 30) * 1000), '27h 05m')
})
