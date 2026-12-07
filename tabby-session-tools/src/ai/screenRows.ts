/** What a terminal's buffer is asked of its rows, to tell which of them to read */
export interface ScreenBuffer {
    /** Rows in the buffer, those scrolled out included */
    length: number
    /** The first row shown on the screen */
    baseY: number
    /** The row the cursor is on, counted from the top of the screen */
    cursorY: number
    getLine: (row: number) => { translateToString: (trimRight?: boolean) => string } | undefined
}

/** The most rows read at a time, whatever count is asked for */
export const MAX_SCREEN_ROWS = 500

/**
 * The rows to read, the last `lines` of what the terminal says: where they start and where they end.
 * The buffer is the terminal's, and `rows` the number of rows its screen has.
 *
 * What the terminal says ends where the cursor is, unless a row below it says something too (the
 * status line of a full-screen program, say). So the rows are counted back from there, and not from
 * the bottom of the screen: with a prompt near the top of a tall screen and nothing below it, the
 * bottom rows are blank, and asked for fewer of them than the screen has, counting from its bottom
 * would leave out all that the terminal had just said.
 */
export function screenRows (buffer: ScreenBuffer, rows: number, lines: number): { startRow: number, endRow: number } {
    const count = Math.max(1, Math.min(MAX_SCREEN_ROWS, Math.trunc(lines)))
    const cursorRow = buffer.baseY + buffer.cursorY
    let endRow = cursorRow
    for (let row = buffer.baseY + rows - 1; row > cursorRow; row--) {
        if (buffer.getLine(row)?.translateToString(true).trim()) {
            endRow = row
            break
        }
    }
    endRow = Math.min(Math.max(buffer.length - 1, 0), Math.max(endRow, 0))
    return { startRow: Math.max(0, endRow - count + 1), endRow }
}
