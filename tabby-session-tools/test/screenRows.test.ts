import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MAX_SCREEN_ROWS, screenRows, type ScreenBuffer } from '../src/ai/screenRows'

/** A buffer of a screen of `rows` rows, showing the last of the rows given, the cursor `cursorY` rows down the screen */
const bufferOf = (rows: number, allRows: string[], cursorY: number): { buffer: ScreenBuffer, rows: number } => {
    const buffer: ScreenBuffer = {
        length: allRows.length,
        baseY: allRows.length - rows,
        cursorY,
        getLine: row => (row >= 0 && row < allRows.length ? { translateToString: () => allRows[row] } : undefined),
    }
    return { buffer, rows }
}

test('a screen with fewer rows than are asked for is read whole, with what was scrolled out above it up to the count', () => {
    // 20 rows scrolled out and a screen of 22, the cursor at its bottom
    const scrolledOut = Array.from({ length: 20 }, (_, i) => `old ${i}`)
    const screen = Array.from({ length: 21 }, (_, i) => `screen ${i}`)
    const { buffer, rows } = bufferOf(22, [...scrolledOut, ...screen, 'prompt> '], 21)
    assert.deepEqual(screenRows(buffer, rows, 30), { startRow: 12, endRow: 41 })
})

test('on a screen taller than the count, with the prompt near its top and nothing below, the rows end at the cursor and not at the blank bottom of the screen', () => {
    // what a tall window shows right after a connection: a banner, what was just said, a prompt, and blank rows below
    const all = ['Clink v1.0', '', 'user@host> echo AI_READ_MARKER_123', 'AI_READ_MARKER_123', '', 'user@host> ', ...Array.from({ length: 39 }, () => '')]
    const tall = bufferOf(45, all, 5)
    assert.deepEqual(screenRows(tall.buffer, tall.rows, 30), { startRow: 0, endRow: 5 })
    // with rows scrolled out above, they are read up to the count
    const older = Array.from({ length: 40 }, (_, i) => `older ${i}`)
    const withOlder = bufferOf(45, [...older, ...all.slice(0, 6), ...Array.from({ length: 39 }, () => '')], 5)
    assert.deepEqual(screenRows(withOlder.buffer, withOlder.rows, 30), { startRow: 16, endRow: 45 })
    assert.deepEqual(screenRows(withOlder.buffer, withOlder.rows, 10), { startRow: 36, endRow: 45 })
})

test('a row said below the cursor, as the status line of a full-screen program, is read too', () => {
    const all = [...Array.from({ length: 10 }, () => 'code'), 'code with the cursor', ...Array.from({ length: 33 }, () => ''), '-- INSERT --']
    const editor = bufferOf(45, all, 10)
    assert.deepEqual(screenRows(editor.buffer, editor.rows, 30), { startRow: 15, endRow: 44 })
})

test('the count is kept to whole rows, at least one and at most the most that are read at a time', () => {
    const all = Array.from({ length: 700 }, (_, i) => `line ${i}`)
    const full = bufferOf(45, all, 44)
    assert.deepEqual(screenRows(full.buffer, full.rows, 0), { startRow: 699, endRow: 699 })
    assert.deepEqual(screenRows(full.buffer, full.rows, -5), { startRow: 699, endRow: 699 })
    assert.deepEqual(screenRows(full.buffer, full.rows, 1000), { startRow: 700 - MAX_SCREEN_ROWS, endRow: 699 })
    assert.deepEqual(screenRows(full.buffer, full.rows, 30.6), { startRow: 670, endRow: 699 })
    // an empty buffer has nothing to read, and no row below the first
    const empty = bufferOf(24, [], 0)
    assert.deepEqual(screenRows(empty.buffer, empty.rows, 30), { startRow: 0, endRow: 0 })
})
