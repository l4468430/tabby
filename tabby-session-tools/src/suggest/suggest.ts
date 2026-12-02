import type { CommandEntry } from '../history/commandHistory'

/** A cell of the terminal as the suggester reads it */
export interface ScreenCell {
    getWidth: () => number
    getChars: () => string
}

/** A row of the terminal buffer as the suggester reads it */
export interface ScreenLine {
    /** Whether the row goes on from the one before it, a line too long for the terminal */
    isWrapped: boolean
    length: number
    getCell: (col: number) => ScreenCell | undefined
}

/** The part of a terminal the typed line is read from; the rows are counted from the top of the buffer */
export interface Screen {
    cursorX: number
    cursorRow: number
    cols: number
    getLine: (row: number) => ScreenLine | undefined
}

/** A line as the terminal shows it: its cells, and where the cursor is among them */
export interface ShownLine {
    cells: string[]
    cursor: number
}

/** Code points that take two columns in a terminal: the wide characters of East Asia */
const WIDE_RANGES: readonly [number, number][] = [
    [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
    [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6],
    [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
]
/** Code points that take none: control characters, combining marks, zero-width characters */
const BLANK_RANGES: readonly [number, number][] = [
    [0, 0x1f], [0x7f, 0x7f], [0x300, 0x36f], [0x200b, 0x200f], [0xfe0f, 0xfe0f],
]

const inRanges = (code: number, ranges: readonly [number, number][]): boolean => ranges.some(([from, to]) => code >= from && code <= to)

/** How many columns a character takes up in a terminal: two for the wide ones of East Asia, none for a control character or a combining mark, one otherwise */
export function charWidth (char: string): number {
    const code = char.codePointAt(0) ?? 0
    if (inRanges(code, BLANK_RANGES)) {
        return 0
    }
    return inRanges(code, WIDE_RANGES) ? 2 : 1
}

/** One entry per column of a row: the character of a wide one in its first cell and nothing in its second, a blank for an empty cell */
export function lineCells (line: ScreenLine): string[] {
    const cells: string[] = []
    for (let col = 0; col < line.length; col++) {
        const cell = line.getCell(col)
        if (!cell) {
            cells.push(' ')
        } else if (cell.getWidth() === 0) {
            cells.push('')
        } else {
            const chars = cell.getChars()
            cells.push(cell.getWidth() > 1 ? ([...chars][0] ?? ' ') : (chars || ' '))
        }
    }
    return cells
}

/** Whether nothing is drawn on a row */
export function rowIsBlank (line: ScreenLine | undefined): boolean {
    return !line || !lineCells(line).some(cell => cell.trim())
}

/** More than this many cells of a line are not read */
const MAX_LINE_CELLS = 4096

/**
 * The line the cursor is on as the terminal shows it: a line too long for the terminal is shown
 * on several rows, which are joined here. Null when the cursor is off the buffer, or when the
 * line goes on for more rows than are looked into.
 */
export function logicalLine (screen: Screen): ShownLine | null {
    let row = screen.cursorRow
    let first = screen.getLine(row)
    if (!first) {
        return null
    }
    // A prompt and a command take a few rows at the most. A line that goes on for longer, as a log
    // without line ends does, is not looked into any further: it is read cell by cell, on every
    // change of the terminal.
    const maxRows = Math.max(1, Math.ceil(MAX_LINE_CELLS / screen.cols))
    let rows = 1
    while (first.isWrapped && row > 0) {
        if (rows >= maxRows) {
            return null
        }
        const above = screen.getLine(row - 1)
        if (!above) {
            break
        }
        row--
        rows++
        first = above
    }
    const cells: string[] = []
    for (let r = row; r <= screen.cursorRow; r++) {
        const line = screen.getLine(r)
        if (!line) {
            return null
        }
        cells.push(...lineCells(line))
    }
    const cursor = Math.min((screen.cursorRow - row) * screen.cols + screen.cursorX, cells.length)
    return { cells, cursor }
}

/** The prompt as it was when the output came to rest: the line up to the cursor, where the shell leaves it after the prompt */
export function promptOf (line: ShownLine): string[] {
    return line.cells.slice(0, line.cursor)
}

/** More than this many cells of typing are not looked into */
const MAX_INPUT_CELLS = 512

/**
 * What is typed on the line, when it can be told: the line begins with the prompt as it was
 * learned, the cursor is at the end of what is typed, and nothing is drawn after it, as a shell
 * showing a suggestion of its own draws there. The row below the cursor's is left out of account
 * when it goes on from it, being part of the same line; otherwise what is drawn on it means the
 * command goes on below, over several lines, and nothing is told either. A cursor in the middle
 * of the typed text has text after it, and is left alone as well.
 */
export function readInput (line: ShownLine, prompt: string[] | null, rowBelow: ScreenLine | undefined): string | null {
    if (!prompt || line.cursor < prompt.length || line.cursor > MAX_INPUT_CELLS) {
        return null
    }
    if (!prompt.every((cell, index) => line.cells[index] === cell)) {
        return null
    }
    if ((line.cells[line.cursor] ?? '').trim()) {
        return null
    }
    if (rowBelow && !rowBelow.isWrapped && !rowIsBlank(rowBelow)) {
        return null
    }
    return line.cells.slice(prompt.length, line.cursor).join('')
}

/**
 * The text after a learned prompt on the current logical line, even if the cursor was moved back
 * into the middle of the line. Used on demand (e.g. "save current line as quick command").
 */
export function readLineAfterPrompt (line: ShownLine, prompt: string[] | null): string | null {
    if (!prompt || line.cursor < prompt.length || line.cells.length > MAX_LINE_CELLS) {
        return null
    }
    if (!prompt.every((cell, index) => line.cells[index] === cell)) {
        return null
    }
    const text = line.cells.slice(prompt.length).join('').trimEnd()
    return text.trim() ? text : null
}

/**
 * The rest of the first command in the history that goes on from what is typed: the commands of
 * the same session before those of the others, a match in case before one out of case. Null when
 * none does, or when what is typed is a command whole.
 */
export function pickSuggestion (input: string, entries: readonly Pick<CommandEntry, 'command' | 'session'>[], session: string): string | null {
    if (!input.trim()) {
        return null
    }
    const lower = input.toLowerCase()
    for (const sameSession of [true, false]) {
        for (const inCase of [true, false]) {
            for (const entry of entries) {
                if ((entry.session === session) !== sameSession || entry.command.length <= input.length) {
                    continue
                }
                const command = inCase ? entry.command : entry.command.toLowerCase()
                if (command.length === entry.command.length && command.startsWith(inCase ? input : lower)) {
                    return entry.command.slice(input.length)
                }
            }
        }
    }
    return null
}

/**
 * The text cut to the columns there are room for, an ellipsis standing for what was cut off;
 * null when not even the ellipsis fits.
 */
export function fitRow (text: string, columns: number): string | null {
    if (columns < 1) {
        return null
    }
    let shown = ''
    let width = 0
    for (const char of text) {
        const charColumns = charWidth(char)
        if (width + charColumns > columns) {
            if (columns < 2) {
                return null
            }
            // the ellipsis takes the column the last character might have filled
            return (width >= columns ? shown.slice(0, -1) : shown) + '…'
        }
        shown += char
        width += charColumns
    }
    return shown
}
