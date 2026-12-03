import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MAX_MATCHES, nextMatchIndex, previousMatchIndex, rowMatches, scanRows, searchPattern, type SearchBuffer, type SearchLine, type SearchMatch } from '../src/search'

// --- fake rows ----------------------------------------------------------------------------------

const COLS = 80
const cell = (chars: string, width = 1) => ({ getWidth: () => width, getChars: () => chars })

/** A row from its text: one cell per character, the rest blank; a wide character in two cells */
function row (text: string): SearchLine {
    const cells: (ReturnType<typeof cell> | undefined)[] = []
    for (const char of text) {
        const wide = char.codePointAt(0)! >= 0x1100 && char.codePointAt(0)! < 0xac00 || char === '👍'
        cells.push(cell(char, wide ? 2 : 1))
        if (wide) {
            cells.push(cell('', 0))
        }
    }
    // what xterm gives: a character per cell, and nothing for the empty half of a wide one
    return { length: COLS, getCell: (col: number) => cells[col], translateToString: () => text }
}

const bufferOf = (texts: string[]): SearchBuffer => {
    const lines = texts.map(row)
    return { length: lines.length, getLine: (r: number) => lines[r] }
}

// --- what a row holds -----------------------------------------------------------------------------

test('a row is searched as it is shown, whatever its case unless asked otherwise, and as a pattern when asked', () => {
    assert.deepEqual(rowMatches(row('echo NEEDLE one needle'), searchPattern('needle')!), [{ x: 5, width: 6 }, { x: 16, width: 6 }])
    assert.deepEqual(rowMatches(row('echo NEEDLE one needle'), searchPattern('needle', { caseSensitive: true })!), [{ x: 16, width: 6 }])
    assert.deepEqual(rowMatches(row('a.c abc axc'), searchPattern('a.c')!), [{ x: 0, width: 3 }], 'dots are literal')
    assert.deepEqual(rowMatches(row('a.c abc axc'), searchPattern('a.c', { regex: true })!), [{ x: 0, width: 3 }, { x: 4, width: 3 }, { x: 8, width: 3 }])
    assert.equal(searchPattern('needle (', { regex: true }), null, 'a pattern that does not compile')
    assert.deepEqual(rowMatches(row('a (b'), searchPattern('(')!), [{ x: 2, width: 1 }], 'a bracket is literal too')
    assert.deepEqual(rowMatches(row('the cat sat'), searchPattern('cat')!), [{ x: 4, width: 3 }])
    assert.deepEqual(rowMatches(row('the cat sat'), searchPattern('cat')!, true), [{ x: 4, width: 3 }])
    assert.deepEqual(rowMatches(row('concatenate'), searchPattern('cat')!, true), [], 'not a whole word')
})

test('a wide character is two columns wide, and what follows it is found where it is shown', () => {
    assert.deepEqual(rowMatches(row('错误: 写入失败 error 错误'), searchPattern('error')!), [{ x: 15, width: 5 }])
    assert.deepEqual(rowMatches(row('👍 error 👎'), searchPattern('error')!), [{ x: 3, width: 5 }])
    assert.deepEqual(rowMatches(row('写入失败 error'), searchPattern('失败')!), [{ x: 4, width: 4 }])
})

// --- scanning the buffer ---------------------------------------------------------------------------

test('the matches of a buffer are listed from the top, each row read once however it wraps', () => {
    const scan = scanRows(bufferOf(['nothing here', 'needle one', 'NEEDLE two', 'nothing', 'needle']), searchPattern('needle')!)
    assert.equal(scan.complete, true)
    assert.deepEqual(scan.matches, [
        { row: 1, col: 0, width: 6 },
        { row: 2, col: 0, width: 6 },
        { row: 4, col: 0, width: 6 },
    ])
})

test('a match that carries over from one row of a wrapped line into the next is not found, as it is in no row whole', () => {
    const scan = scanRows(bufferOf(['ab', 'cd']), searchPattern('bc')!)
    assert.deepEqual(scan.matches, [])
    assert.deepEqual(scanRows(bufferOf(['ab', 'cd']), searchPattern('ab')!).matches, [{ row: 0, col: 0, width: 2 }])
    assert.deepEqual(scanRows(bufferOf(['ab', 'cd']), searchPattern('cd')!).matches, [{ row: 1, col: 0, width: 2 }])
})

test('more matches than are kept are not looked for, the rows after them not being read', () => {
    let read = 0
    const texts = Array.from({ length: 400 }, () => 'a'.repeat(70))
    const buffer: SearchBuffer = { length: texts.length, getLine: (r: number) => { read++; return row(texts[r]) } }
    const scan = scanRows(buffer, searchPattern('a')!)
    assert.equal(scan.complete, false)
    assert.equal(scan.matches.length, MAX_MATCHES)
    assert.ok(read < 400, `only ${read} rows were read`)
    assert.equal(read, Math.ceil(MAX_MATCHES / 70))
})

// --- going from match to match -------------------------------------------------------------------

// matches on rows 0, 1 and two on row 3
const MATCHES: SearchMatch[] = [
    { row: 0, col: 2, width: 3 },
    { row: 1, col: 5, width: 2 },
    { row: 3, col: 0, width: 2 },
    { row: 3, col: 7, width: 3 },
]
const selected = (match: SearchMatch) => ({ start: { x: match.col, y: match.row }, end: { x: match.col + match.width, y: match.row } })

test('onwards goes to the match after the one selected, and round at the end; with nothing selected, to the first', () => {
    assert.equal(nextMatchIndex(MATCHES, null, true), 0)
    assert.equal(nextMatchIndex(MATCHES, selected(MATCHES[1]), true), 2)
    assert.equal(nextMatchIndex(MATCHES, selected(MATCHES[3]), true), 0, 'past the last, the first again')
    assert.equal(nextMatchIndex(MATCHES, selected(MATCHES[0]), true), 1)
})

test('backwards goes to the match before the one selected, and round at the start; with nothing selected, to the last', () => {
    assert.equal(previousMatchIndex(MATCHES, null, true), 3)
    assert.equal(previousMatchIndex(MATCHES, selected(MATCHES[2]), true), 1)
    assert.equal(previousMatchIndex(MATCHES, selected(MATCHES[0]), true), 3, 'before the first, the last again')
})

test('the one match there is comes back whichever way one goes', () => {
    const one: SearchMatch[] = [{ row: 5, col: 1, width: 4 }]
    assert.equal(nextMatchIndex(one, selected(one[0]), true), 0)
    assert.equal(previousMatchIndex(one, selected(one[0]), true), 0)
    assert.equal(nextMatchIndex([], null, true), -1)
    assert.equal(previousMatchIndex([], null, true), -1)
})

test('a new text is looked for from the start of the selection: forwards the first match at or after it', () => {
    assert.equal(nextMatchIndex(MATCHES, { start: { x: 3, y: 3 }, end: { x: 5, y: 3 } }, false), 3)
    assert.equal(nextMatchIndex(MATCHES, { start: { x: 0, y: 3 }, end: { x: 1, y: 3 } }, false), 2, 'the match the selection is in')
    assert.equal(nextMatchIndex(MATCHES, { start: { x: 0, y: 2 }, end: { x: 1, y: 2 } }, false), 2)
    assert.equal(nextMatchIndex(MATCHES, { start: { x: 9, y: 3 }, end: { x: 10, y: 3 } }, false), 0, 'nothing after: round')
})

test('a new text searched backwards is looked for forwards on the row of the selection first, else before the end of it', () => {
    assert.equal(previousMatchIndex(MATCHES, { start: { x: 3, y: 3 }, end: { x: 5, y: 3 } }, false), 3, 'the next match on the same row')
    assert.equal(previousMatchIndex(MATCHES, { start: { x: 0, y: 2 }, end: { x: 3, y: 2 } }, false), 1, 'nothing on that row: the last one before it')
    assert.equal(previousMatchIndex(MATCHES, { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }, false), 0, 'the match at the selection')
})

test('going on with the same text starts after the match stood on, so that it is not found again', () => {
    // a selection that ends before a match on its row: that match comes next
    assert.equal(nextMatchIndex(MATCHES, { start: { x: 0, y: 3 }, end: { x: 3, y: 3 } }, true), 3)
    // a match that only ends after the selection starts is not one that ends before it
    assert.equal(previousMatchIndex(MATCHES, { start: { x: 1, y: 3 }, end: { x: 4, y: 3 } }, true), 1)
})

// --- with nothing selected, the search starts from what is in view -------------------------------

const SPREAD: SearchMatch[] = [
    { row: 2, col: 0, width: 1 },
    { row: 40, col: 0, width: 1 },
    { row: 80, col: 0, width: 1 },
    { row: 200, col: 0, width: 1 },
    { row: 230, col: 0, width: 1 },
    { row: 400, col: 0, width: 1 },
]

test('onwards from the view lands on the first match at or below the top row in view, not at the top of the buffer', () => {
    // the view shows rows 100..126: the next match is the one on row 200
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 100 }), 3)
    // a match on the very top row in view counts
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 200 }), 3)
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 201 }), 4)
    // nothing below the view, at the bottom of the buffer: round to the first
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 401 }), 0)
})

test('backwards from the view lands on the last match on or above the bottom row in view, not at the end of the buffer', () => {
    // the view shows rows 100..126: there is no match in it, so the one before it, on row 80
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 126 }), 2)
    // the view shows rows 200..226: the match on row 230 is below it, so the one on row 200 is the last in view
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 226 }), 3)
    // the view shows rows 184..210: the match on row 200 is in it
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 210 }), 3)
    // the view shows rows 205..231: the match on row 230 is in it, and is the lowest
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 231 }), 4)
    // a match on the very bottom row in view counts, wherever on the row it starts
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 200 }), 3)
    // nothing above the view, at the top of the buffer: round to the last
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 1 }), 5)
})

test('without an origin the old behaviour stands: the first, and the last', () => {
    assert.equal(nextMatchIndex(SPREAD, null, true), 0)
    assert.equal(previousMatchIndex(SPREAD, null, true), 5)
    // an origin is ignored once there is a selection to go on from
    assert.equal(nextMatchIndex(SPREAD, selected(SPREAD[2]), true, { x: 0, y: 100 }), 3)
    assert.equal(previousMatchIndex(SPREAD, selected(SPREAD[2]), true, { x: 0, y: 226 }), 1)
})

test('when wrapAround is false, searching past the end returns -1 instead of jumping to the opposite end', () => {
    // view at the bottom of the buffer, no match below: returns -1 instead of jumping to row 2
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 401 }, false), -1)
    // standing on the last match, searching down without wrapAround: returns -1
    assert.equal(nextMatchIndex(SPREAD, selected(SPREAD[5]), true, undefined, false), -1)
    // view at the top of the buffer, no match above: returns -1 instead of jumping to row 400
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 1 }, false), -1)
    // standing on the first match, searching up without wrapAround: returns -1
    assert.equal(previousMatchIndex(SPREAD, selected(SPREAD[0]), true, undefined, false), -1)
    // when a match IS available in the requested direction, wrapAround=false still finds it
    assert.equal(nextMatchIndex(SPREAD, null, true, { x: 0, y: 100 }, false), 3)
    assert.equal(previousMatchIndex(SPREAD, null, true, { x: 0, y: 126 }, false), 2)
})
