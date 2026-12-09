import type { SearchOptions } from './frontends/frontend'

/**
 * Characters next to which a whole word ends: whitespace, punctuation and symbols. Letters,
 * digits, underscores and the characters of other scripts, CJK among them, belong to a word.
 */
const NON_WORD_CHARACTERS = ' ~!@#$%^&*()+`-=[]{}|\\;:"\',./<>?'

/**
 * More matches than these are not kept. A character that is on every row of a full buffer has
 * millions of them; the first of them are found and counted, and the rest are not looked for.
 */
export const MAX_MATCHES = 20000

/** A cell of the terminal as the search reads it */
export interface SearchCell {
    getWidth: () => number
    getChars: () => string
}

/** A row of the terminal buffer as the search reads it */
export interface SearchLine {
    length: number
    /** Whether the row goes on from the one before it, a line of text too long for the terminal having been wrapped */
    isWrapped?: boolean
    getCell: (col: number) => SearchCell | undefined
    translateToString: (trimRight?: boolean) => string
}

/** The part of a terminal buffer a search reads */
export interface SearchBuffer {
    /** Rows in the buffer */
    length: number
    getLine: (row: number) => SearchLine | undefined
}

/** A match of the search: the row it starts on, the column it starts at, and how many columns it covers there */
export interface SearchMatch {
    row: number
    col: number
    width: number
    /**
     * What a match takes on each row when it carries over from one row of a wrapped line into the
     * next; the first is the match itself. Not there for a match that lies within one row.
     */
    parts?: SearchMatchPart[]
}

export interface SearchMatchPart {
    row: number
    col: number
    width: number
}

/**
 * Rows read together at the most. The rows of one line of text, wrapped over several of them, are
 * read as one line, so that a match carrying over from one row to the next is found. A line
 * wrapped over more rows than this is read in stretches of this many rows, cut where a row is a
 * multiple of this, wherever the line began: a stream that prints no line ends for thousands of
 * rows is not joined whole, and which rows a row is read with is known from the row alone, so the
 * rows in view are read as the whole buffer was without going back to where the line began.
 */
export const MAX_WRAPPED_ROWS = 200

/** Rows of the buffer read as one line of text: the row the first of them is on, and them in order */
export interface RowGroup {
    start: number
    lines: SearchLine[]
}

/**
 * The groups of rows that lie between `from` and `to`, as the search reads them: the rows of one
 * line of text together, a line longer than MAX_WRAPPED_ROWS in stretches of that many rows, cut
 * at the rows that are a multiple of it. A row that goes on from the one before it is read with
 * the rows of its line that are left above it, back to that cut at the most, and a group is read
 * whole also where the rows asked for end before it does, so that a match carrying on past them is
 * found. Each row is read once, and the one after each group once more, to know whether it goes on
 * from it.
 */
export function * rowGroups (buffer: SearchBuffer, from: number, to: number): Generator<RowGroup> {
    let row = Math.max(0, from)
    const least = row - row % MAX_WRAPPED_ROWS
    while (row > least && buffer.getLine(row)?.isWrapped) {
        row--
    }
    let line = buffer.getLine(row)
    while (line && row < to) {
        const lines = [line]
        // where the group ends at the latest: the row after the next cut
        const most = row - row % MAX_WRAPPED_ROWS + MAX_WRAPPED_ROWS
        let next = buffer.getLine(row + 1)
        while (next?.isWrapped && row + lines.length < most) {
            lines.push(next)
            next = buffer.getLine(row + lines.length)
        }
        yield { start: row, lines }
        row += lines.length
        line = next
    }
}

/** A position in the buffer: a row and a column */
export interface SearchPosition {
    x: number
    y: number
}

/** What is selected in the terminal: where it starts and where it ends */
export interface SearchSelection {
    start: SearchPosition
    end: SearchPosition
}

/** The matches of a search over a buffer, and whether all of them were looked for */
export interface Scan {
    matches: SearchMatch[]
    /** False when more matches than are kept were found, the rows after the last of them not being looked at */
    complete: boolean
}

/** What the search looks for, as one pattern that finds every match in a row; null when the pattern does not compile */
export function searchPattern (term: string, options?: Pick<SearchOptions, 'regex' | 'caseSensitive'>): RegExp | null {
    try {
        const literal = options?.regex ? term : term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(literal, `g${options?.caseSensitive ? '' : 'i'}`)
    } catch {
        return null
    }
}

/** Whether `term` at `index` of `text` has no word character next to it */
function wholeWord (index: number, text: string, term: string): boolean {
    return (index === 0 || NON_WORD_CHARACTERS.includes(text.charAt(index - 1))) &&
        (index + term.length === text.length || NON_WORD_CHARACTERS.includes(text.charAt(index + term.length)))
}

/** For each character of the text of a row, the column of the cell it comes from */
function textColumns (line: SearchLine, length: number): number[] {
    const columns: number[] = []
    for (let col = 0; col < line.length && columns.length < length; col++) {
        // an empty cell is a blank in the text, and the empty half of a wide character nothing
        const cell = line.getCell(col)
        if (!cell) {
            break
        }
        const chars = cell.getWidth() === 0 ? '' : (cell.getChars() || ' ')
        for (let i = chars.length; i > 0; i--) {
            columns.push(col)
        }
    }
    return columns
}

/**
 * Where `pattern` is found on one row of the terminal, in columns. Only the row itself is looked
 * at, the way a row is shown: a match that carries over from one row of a wrapped line into the
 * next is not found here; `lineMatches` finds it where the rows of the line are given together.
 */
export function rowMatches (line: SearchLine, pattern: RegExp, wholeWordOnly: boolean): { x: number, width: number }[] {
    const raw = line.translateToString()
    const text = raw.trimEnd()
    // a wide character makes the text shorter than the row, after which the place of a character in the text is not its column
    const columns = raw.length === line.length ? null : textColumns(line, raw.length)
    const matches: { x: number, width: number }[] = []
    for (const match of text.matchAll(pattern)) {
        const index = match.index ?? 0
        if (!match[0].length || (wholeWordOnly && !wholeWord(index, text, match[0]))) {
            continue
        }
        const first = columns?.[index] ?? index
        const last = columns?.[index + match[0].length - 1] ?? (index + match[0].length - 1)
        matches.push({ x: first, width: last + (line.getCell(last)?.getWidth() ?? 1) - first })
    }
    return matches
}

/** The index of the last of `starts`, which are in order, that is not above `index`; 0 when all are */
function rowStartingAtOrBefore (starts: number[], index: number): number {
    let low = 0
    let high = starts.length - 1
    let found = 0
    while (low <= high) {
        const middle = (low + high) >> 1
        if (starts[middle] <= index) {
            found = middle
            low = middle + 1
        } else {
            high = middle - 1
        }
    }
    return found
}

/**
 * Where `pattern` is found in a line of text that the terminal shows on `lines`, rows in order: a
 * line of its own, or one wrapped over several rows. A match is given where it starts, with what
 * it takes on each row it carries over to. `firstRow` is the row of the first of `lines`.
 */
export function lineMatches (lines: SearchLine[], firstRow: number, pattern: RegExp, wholeWordOnly: boolean): SearchMatch[] {
    if (lines.length === 1) {
        return rowMatches(lines[0], pattern, wholeWordOnly).map(({ x, width }) => ({ row: firstRow, col: x, width }))
    }
    const texts = lines.map(line => line.translateToString())
    // a wide character makes the text of a row shorter than the row, after which the place of a character in the text is not its column
    const columns = lines.map((line, i) => (texts[i].length === line.length ? null : textColumns(line, texts[i].length)))
    const starts: number[] = []
    let length = 0
    for (const text of texts) {
        starts.push(length)
        length += text.length
    }
    const text = texts.join('').trimEnd()
    const matches: SearchMatch[] = []
    for (const match of text.matchAll(pattern)) {
        const from = match.index ?? 0
        const to = from + match[0].length
        if (!match[0].length || (wholeWordOnly && !wholeWord(from, text, match[0]))) {
            continue
        }
        const parts: SearchMatchPart[] = []
        for (let i = rowStartingAtOrBefore(starts, from); i < lines.length && starts[i] < to; i++) {
            const rowFrom = Math.max(from, starts[i])
            const rowTo = Math.min(to, starts[i] + texts[i].length)
            if (rowFrom >= rowTo) {
                continue
            }
            const cols = columns[i]
            const firstCol = cols?.[rowFrom - starts[i]] ?? (rowFrom - starts[i])
            const last = rowTo - 1 - starts[i]
            const lastCol = cols?.[last] ?? last
            parts.push({ row: firstRow + i, col: firstCol, width: lastCol + (lines[i].getCell(lastCol)?.getWidth() ?? 1) - firstCol })
        }
        if (parts.length > 1) {
            matches.push({ ...parts[0], parts })
        } else if (parts.length === 1) {
            matches.push(parts[0])
        }
    }
    return matches
}

/**
 * Every match of the pattern on every line of the buffer, from the top, read in the groups
 * `rowGroups` gives. xterm's search addon starts a wrapped line over from its first row for every
 * row of it, which takes a time that grows with the square of the line's length: a log that prints
 * no line ends for a few thousand rows has a search take a minute there.
 */
export function scanRows (buffer: SearchBuffer, pattern: RegExp, wholeWordOnly: boolean): Scan {
    const matches: SearchMatch[] = []
    for (const { start, lines } of rowGroups(buffer, 0, buffer.length)) {
        for (const match of lineMatches(lines, start, pattern, wholeWordOnly)) {
            if (matches.length >= MAX_MATCHES) {
                return { matches, complete: false }
            }
            matches.push(match)
        }
    }
    return { matches, complete: true }
}

/**
 * What is painted on the rows in view for the parts of the matches there. Parts on one row that
 * overlap or touch are painted as one. Every part painted is an element of the page, and many
 * thousands of them at once bring the terminal to a halt: past `limit` pieces, each row is painted
 * from its first part to its last as one, which is one stretch of colour anyway where matches
 * come so thick.
 */
export function highlightRuns (parts: SearchMatchPart[], limit: number): SearchMatchPart[] {
    const partsOfRow = new Map<number, SearchMatchPart[]>()
    for (const part of parts) {
        const onRow = partsOfRow.get(part.row)
        if (onRow) {
            onRow.push(part)
        } else {
            partsOfRow.set(part.row, [part])
        }
    }
    const rows = [...partsOfRow.entries()].sort(([a], [b]) => a - b)
    const fromFirstToLast = (onRow: SearchMatchPart[]): SearchMatchPart => {
        let col = onRow[0].col
        let end = col + onRow[0].width
        for (const part of onRow) {
            col = Math.min(col, part.col)
            end = Math.max(end, part.col + part.width)
        }
        return { row: onRow[0].row, col, width: end - col }
    }
    const joined = (onRow: SearchMatchPart[]): SearchMatchPart[] => {
        const runs: SearchMatchPart[] = []
        let run: SearchMatchPart | null = null
        for (const part of [...onRow].sort((a, b) => a.col - b.col)) {
            if (run && part.col <= run.col + run.width) {
                run.width = Math.max(run.width, part.col + part.width - run.col)
            } else {
                run = { row: part.row, col: part.col, width: part.width }
                runs.push(run)
            }
        }
        return runs
    }
    const runs = rows.flatMap(([, onRow]) => joined(onRow))
    return runs.length > limit ? rows.map(([, onRow]) => fromFirstToLast(onRow)) : runs
}

/** The first match at or after a position; the count of matches when there is none */
function firstFrom (matches: SearchMatch[], x: number, y: number): number {
    let low = 0
    let high = matches.length
    while (low < high) {
        const middle = (low + high) >> 1
        const match = matches[middle]
        if (match.row < y || (match.row === y && match.col < x)) {
            low = middle + 1
        } else {
            high = middle
        }
    }
    return low
}

/** The last match that ends at or before a position; -1 when there is none */
function lastEndingAtOrBefore (matches: SearchMatch[], x: number, y: number): number {
    let low = 0
    let high = matches.length - 1
    let found = -1
    while (low <= high) {
        const middle = (low + high) >> 1
        const match = matches[middle]
        if (match.row < y || (match.row === y && match.col + match.width <= x)) {
            found = middle
            low = middle + 1
        } else {
            high = middle - 1
        }
    }
    return found
}

/**
 * The match a search onwards lands on: from the end of the selection when the search goes on with
 * the same text, else from its start. With no selection, the search starts from `origin`, the top
 * of what is in view, so that it goes on from what the user is looking at rather than from the
 * top of the buffer; without an origin, the first of all. Past the last, wraps to the first when
 * `wrapAround` is true, else returns -1.
 */
export function nextMatchIndex (
    matches: SearchMatch[],
    selection: SearchSelection | null,
    sameText: boolean,
    origin?: SearchPosition,
    wrapAround = true,
): number {
    if (!matches.length) {
        return -1
    }
    if (!selection) {
        if (!origin) {
            return 0
        }
        const index = firstFrom(matches, origin.x, origin.y)
        return index < matches.length ? index : (wrapAround ? 0 : -1)
    }
    const from = sameText ? selection.end : selection.start
    const index = firstFrom(matches, from.x, from.y)
    return index < matches.length ? index : (wrapAround ? 0 : -1)
}

/**
 * The match a search backwards lands on: the last one that ends before the selection when the
 * search goes on with the same text. A new text is looked for forwards from the start of the
 * selection first, on the same row, and the last match ending at or before the end of the
 * selection otherwise. With no selection, the last match on or above `origin`, the bottom of what
 * is in view, so that the search goes back from what the user is looking at; the last of all
 * without an origin. Before the first, wraps to the last when `wrapAround` is true, else -1.
 */
export function previousMatchIndex (
    matches: SearchMatch[],
    selection: SearchSelection | null,
    sameText: boolean,
    origin?: SearchPosition,
    wrapAround = true,
): number {
    if (!matches.length) {
        return -1
    }
    if (!selection) {
        if (!origin) {
            return matches.length - 1
        }
        // a match that starts on the bottom row counts, however far on it the row is scrolled to
        const index = lastEndingAtOrBefore(matches, Number.MAX_SAFE_INTEGER, origin.y)
        return index >= 0 ? index : (wrapAround ? matches.length - 1 : -1)
    }
    if (!sameText) {
        const forwards = firstFrom(matches, selection.start.x, selection.start.y)
        if (forwards < matches.length && matches[forwards].row === selection.start.y) {
            return forwards
        }
    }
    const from = sameText ? selection.start : selection.end
    const index = lastEndingAtOrBefore(matches, from.x, from.y)
    return index >= 0 ? index : (wrapAround ? matches.length - 1 : -1)
}
