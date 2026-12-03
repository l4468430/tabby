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
    getCell: (col: number) => SearchCell | undefined
    translateToString: (trimRight?: boolean) => string
}

/** The part of a terminal buffer a search reads */
export interface SearchBuffer {
    /** Rows in the buffer */
    length: number
    getLine: (row: number) => SearchLine | undefined
}

/** A match of the search: the row it is on, the column it starts at, and how many columns it covers */
export interface SearchMatch {
    row: number
    col: number
    width: number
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
 * next is not found, as it is in no row whole.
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

/**
 * Every match of the pattern on every row of the buffer, from the top, each row read once whatever
 * it wraps over. xterm's search addon starts a wrapped line over from its first row for every row
 * of it, which takes a time that grows with the square of the line's length: a log that prints
 * no line ends for a few thousand rows has a search take a minute there.
 */
export function scanRows (buffer: SearchBuffer, pattern: RegExp, wholeWordOnly: boolean): Scan {
    const matches: SearchMatch[] = []
    for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row)
        if (!line) {
            continue
        }
        for (const { x, width } of rowMatches(line, pattern, wholeWordOnly)) {
            if (matches.length >= MAX_MATCHES) {
                return { matches, complete: false }
            }
            matches.push({ row, col: x, width })
        }
    }
    return { matches, complete: true }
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
