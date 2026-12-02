import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandSuggester, SuggesterHost } from '../src/suggest/commandSuggester'
import { charWidth, fitRow, lineCells, logicalLine, pickSuggestion, readInput, promptOf, Screen, ScreenLine } from '../src/suggest/suggest'
import type { CommandEntry } from '../src/history/commandHistory'

// --- fake screens -------------------------------------------------------------------------------

const COLS = 80
const cell = (chars: string, width = 1) => ({ getWidth: () => width, getChars: () => chars })

/** A row from its text, 80 cells wide: a wide character in two cells, the rest blank */
function row (text: string, isWrapped = false): ScreenLine {
    const cells: (ReturnType<typeof cell> | undefined)[] = []
    for (const char of text) {
        const width = charWidth(char)
        cells.push(cell(char, width))
        if (width === 2) {
            cells.push(cell('', 0))
        }
    }
    cells.length = COLS
    return { isWrapped, length: COLS, getCell: (col: number) => cells[col] }
}

function show (rows: ScreenLine[], cursorX: number, cursorRow = 0): Screen {
    return { cursorX, cursorRow, cols: COLS, getLine: (r: number) => rows[r] }
}

const HISTORY: CommandEntry[] = [
    { command: 'git status', at: 3, session: 'local' },
    { command: 'git stash', at: 2, session: 'ssh' },
    { command: 'CD /temp', at: 1, session: 'local' },
]

// --- cells and widths ---------------------------------------------------------------------------

test('a character is one column wide, the wide ones of East Asia two, a combining mark none', () => {
    assert.equal(charWidth('a'), 1)
    assert.equal(charWidth('字'), 2)
    assert.equal(charWidth('\u0301'), 0)
    assert.equal(charWidth('👍'), 2)
})

test('a row is one entry per column: a wide character in its first cell, nothing in its second, a blank for an empty cell', () => {
    const cells = [cell('a'), cell('字', 2), cell('', 0), undefined]
    const line: ScreenLine = { isWrapped: false, length: 4, getCell: col => cells[col] }
    assert.deepEqual(lineCells(line), ['a', '字', '', ' '])
})

test('a line too long for the terminal is shown on several rows, which are one line with the cursor in it', () => {
    const rows = [row(`${'C:\\work>echo '}${'1234567890'.repeat(10)}`, false), row('1234', true), row('', false)]
    const line = logicalLine(show(rows, 4, 1))
    assert.ok(line)
    assert.equal(line.cells.length, 2 * COLS)
    assert.equal(line.cursor, COLS + 4)
    // the prompt is what is before the cursor when the output came to rest
    assert.deepEqual(promptOf({ cells: ['a', 'b'], cursor: 1 }), ['a'])
})

// --- reading what is typed ----------------------------------------------------------------------

const PROMPT = 'C:\\work>'
const promptCells = () => [...PROMPT]

test('what is typed is what follows the prompt up to the cursor', () => {
    const line = { cells: [...`${PROMPT}git st`], cursor: 14 }
    assert.equal(readInput(line, promptCells(), undefined), 'git st')
    assert.equal(readInput(line, promptCells(), row('')), 'git st', 'a blank row below is fine')
    assert.equal(readInput({ cells: [...`${PROMPT}git `], cursor: 12 }, promptCells(), undefined), 'git ', 'a trailing blank is typed too')
    assert.equal(readInput(line, null, undefined), null, 'nothing is known without a prompt')
    assert.equal(readInput({ cells: [...`other>git st`], cursor: 14 }, promptCells(), undefined), null, 'the line begins with another prompt')
})

test('nothing is read when something is drawn after the cursor, as a shell showing a suggestion of its own draws', () => {
    assert.equal(readInput({ cells: [...`${PROMPT}git status`], cursor: 14 }, promptCells(), undefined), null)
    assert.equal(readInput({ cells: [...`${PROMPT}git st`], cursor: 10 }, promptCells(), undefined), null, 'the cursor is in the middle of the text')
})

test('a command that goes on below, over several rows, is left alone; a wrapped row below is the same line', () => {
    const line = { cells: [...`${PROMPT}git st`], cursor: 14 }
    assert.equal(readInput(line, promptCells(), row('> more')), null)
    assert.equal(readInput(line, promptCells(), row('atus', true)), 'git st')
})

// --- matching the history -----------------------------------------------------------------------

test('the rest of the first command that goes on from what is typed is suggested, the session\'s own before the others\'', () => {
    assert.equal(pickSuggestion('git st', HISTORY, 'local'), 'atus')
    assert.equal(pickSuggestion('git st', HISTORY, 'ssh'), 'ash', 'from the point of view of the other session')
    assert.equal(pickSuggestion('cd', HISTORY, 'local'), ' /temp', 'out of case comes last')
    assert.equal(pickSuggestion('git status', HISTORY, 'local'), null, 'a command whole')
    assert.equal(pickSuggestion('   ', HISTORY, 'local'), null, 'nothing typed')
    assert.equal(pickSuggestion('zzz', HISTORY, 'local'), null)
})

test('a suggestion is cut to the columns left on the row, an ellipsis for what was cut', () => {
    assert.equal(fitRow('atus', 10), 'atus')
    assert.equal(fitRow('abcdef', 4), 'abc…')
    assert.equal(fitRow('abcdef', 6), 'abcdef')
    assert.equal(fitRow('abcdef', 1), null)
    assert.equal(fitRow('汉字汉字汉', 5), '汉字…', 'a wide character is two columns')
    assert.equal(fitRow('汉字汉字汉', 6), '汉字…', 'the ellipsis takes the place of the last character when the row is filled')
    assert.equal(fitRow('汉字汉字汉', 10), '汉字汉字汉')
    assert.equal(fitRow('汉字汉字汉', 8), '汉字汉…')
})

// --- the suggester ------------------------------------------------------------------------------

function harness (history = HISTORY, minLength = 1) {
    const state = {
        screen: null as Screen | null,
        /** How many times the screen was read */
        screenReads: 0,
        shown: null as string | null,
        accept: null as (() => void) | null,
        sent: [] as string[],
        tracker: { pending: '', dirty: false },
        rest: null as (() => void) | null,
    }
    const host: SuggesterHost = {
        screen: () => {
            state.screenReads++
            return state.screen
        },
        show: (text, accept) => {
            state.shown = text
            state.accept = accept
        },
        send: text => state.sent.push(text),
        history: () => history,
        session: () => 'local',
        minLength: () => minLength,
        tracker: () => state.tracker,
        rest: callback => {
            state.rest = callback
        },
    }
    /** The output comes to rest, as it does a moment after the last of it */
    const rests = () => {
        const callback = state.rest
        state.rest = null
        callback?.()
    }
    return { suggester: new CommandSuggester(host), state, rests }
}

/** Brings the suggester to a prompt it learned, with nothing typed */
function atPrompt (h: ReturnType<typeof harness>, prompt = PROMPT): void {
    h.state.screen = show([row(prompt)], prompt.length)
    h.suggester.refresh()
    h.rests()
}

test('the prompt is learned when the output comes to rest, and the rest of a command typed before is shown and sent when taken', () => {
    const h = harness()
    h.state.screen = show([row(PROMPT)], PROMPT.length)
    h.suggester.refresh()
    assert.equal(h.state.shown, null, 'nothing comes before the prompt is known')
    h.rests()
    assert.equal(h.state.shown, null, 'nor of an empty line')
    assert.equal(h.state.rest, null, 'the prompt is learned once')

    h.state.tracker.pending = 'git st'
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')
    assert.equal(h.state.rest, null, 'no new prompt is looked for while typing')

    h.state.accept?.()
    assert.deepEqual(h.state.sent, ['atus'])
    h.state.tracker.pending = 'git status'
    h.state.screen = show([row(`${PROMPT}git status`)], PROMPT.length + 10)
    h.suggester.refresh()
    assert.equal(h.state.shown, null, 'the command whole is left alone')
})

test('nothing is suggested before the minimum length, nor without a screen', () => {
    const h = harness(HISTORY, 2)
    atPrompt(h)
    h.state.tracker.pending = 'g'
    h.state.screen = show([row(`${PROMPT}g`)], PROMPT.length + 1)
    h.suggester.refresh()
    assert.equal(h.state.shown, null)
    h.state.screen = null
    h.suggester.refresh()
    assert.equal(h.state.shown, null)
})

test('after Backspace took a suggestion away, the shorter line is not suggested again until it changes some other way', () => {
    const h = harness()
    atPrompt(h)
    h.state.tracker.pending = 'git st'
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')

    h.suggester.typed('\x7f')
    h.state.tracker.pending = 'git s'
    h.state.screen = show([row(`${PROMPT}git s`)], PROMPT.length + 5)
    h.suggester.refresh()
    assert.equal(h.state.shown, null)

    h.suggester.typed('t')
    h.state.tracker.pending = 'git st'
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')
})

test('a command that prints in bursts comes to its prompt at last, and that prompt is learned then', () => {
    const h = harness()
    h.suggester.typed('dir\r')
    h.state.screen = show([row('Compiling module 1')], 18)
    h.suggester.refresh()
    h.rests()
    assert.equal(h.state.shown, null)

    h.state.screen = show([row('Compiling module 2')], 18)
    h.suggester.refresh()
    h.rests()
    atPrompt(h)

    h.state.tracker.pending = 'cd'
    h.state.screen = show([row(`${PROMPT}cd`)], PROMPT.length + 2)
    h.suggester.refresh()
    assert.equal(h.state.shown, ' /temp')
})

test('the prompt is not learned over a line that is being typed', () => {
    const h = harness()
    atPrompt(h)
    // a job that finished in the background has the prompt drawn anew, under what was typed
    h.state.tracker.pending = 'gi'
    h.state.screen = show([row('[1] Done'), row(`${PROMPT}gi`)], PROMPT.length + 2, 1)
    h.suggester.refresh()
    h.rests()
    assert.equal(h.state.shown, 't status')
})

test('a line completed by the shell is read off the screen, and the prompt is not learned over it', () => {
    const h = harness()
    atPrompt(h)
    h.suggester.typed('\t')
    h.state.tracker.dirty = true
    h.state.screen = show([row(`${PROMPT}git `)], PROMPT.length + 4)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'status')
    assert.equal(h.state.rest, null, 'the line is on screen, but was not typed')
})

test('Enter, or Ctrl-C, has the prompt learned anew', () => {
    const h = harness()
    atPrompt(h)
    h.suggester.typed('\r')
    h.state.screen = show([row('D:\\>'), row('')], 4)
    h.suggester.refresh()
    assert.ok(h.state.rest, 'the prompt is looked for')
    h.rests()
    h.state.tracker.pending = 'cd'
    h.state.screen = show([row('D:\\>cd'), row('')], 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, ' /temp')
})

test('a suggestion shown goes when the terminal has none to show, or the suggester is disposed', () => {
    const h = harness()
    atPrompt(h)
    h.state.tracker.pending = 'git st'
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')
    h.state.screen = null
    h.suggester.refresh()
    assert.equal(h.state.shown, null)
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')
    h.suggester.dispose()
    assert.equal(h.state.shown, null)
})

test('a line that goes on for more rows than are looked into, as a log without line ends does, is left alone', () => {
    const wrapped = (count: number) => Array.from({ length: count }, (_, i) => row(i === 0 ? 'start of a very long line' : 'goes on and on', i > 0))
    assert.equal(logicalLine(show(wrapped(60), 5, 59)), null)
    const line = logicalLine(show(wrapped(10), 5, 9))
    assert.ok(line)
    assert.equal(line.cells.length, 10 * COLS)
    assert.equal(line.cursor, 9 * COLS + 5)
})

test('while output streams and nothing is typed, the screen is not read; the prompt is looked for when the output rests', () => {
    const h = harness()
    atPrompt(h)
    h.state.screenReads = 0
    for (let i = 0; i < 100; i++) {
        h.state.screen = show([row(`line of output ${i}`)], 17)
        h.suggester.refresh()
    }
    assert.equal(h.state.screenReads, 0, 'nothing is typed and nothing shown')
    assert.ok(h.state.rest, 'the prompt is looked for once the output comes to rest')
    h.rests()
    assert.ok(h.state.screenReads > 0)
})

test('after the suggester is disposed, a look at the screen queued before is not carried out', () => {
    const h = harness()
    atPrompt(h)
    h.state.tracker.pending = 'git st'
    h.state.screen = show([row(`${PROMPT}git st`)], PROMPT.length + 6)
    h.suggester.refresh()
    assert.equal(h.state.shown, 'atus')
    h.suggester.dispose()
    assert.equal(h.state.shown, null)
    h.state.screenReads = 0
    h.suggester.typed('x')
    h.suggester.refresh()
    assert.equal(h.state.screenReads, 0)
})

test('currentLine reads the typed text after the learned prompt even when the cursor is in the middle', () => {
    const h = harness()
    assert.equal(h.suggester.currentLine(show([row(`${PROMPT}ls -la`)], PROMPT.length + 6)), null)
    atPrompt(h)
    // cursor at end
    assert.equal(h.suggester.currentLine(show([row(`${PROMPT}git commit -m hi`)], PROMPT.length + 16)), 'git commit -m hi')
    // cursor in the middle of the command
    assert.equal(h.suggester.currentLine(show([row(`${PROMPT}git commit -m hi`)], PROMPT.length + 4)), 'git commit -m hi')
    // empty input at prompt
    assert.equal(h.suggester.currentLine(show([row(PROMPT)], PROMPT.length)), null)
    // prompt does not match
    assert.equal(h.suggester.currentLine(show([row('other> ls')], 9)), null)
})
