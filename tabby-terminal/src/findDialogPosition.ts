/** The smallest gap left between the dialog and the edge of the window */
export const FIND_DIALOG_EDGE_GAP = 8

/** How much of the title bar, with its close button, is kept in view */
const MIN_VISIBLE_HEADER = 72

/** Where the find dialog stands: its top-left corner, or null for the default place (top right) */
export interface FindDialogPosition {
    left: number
    top: number
}

/**
 * Where the dialog ends up after a drag from `start` by (`dx`, `dy`), in a window of the given
 * size. The whole title bar stays reachable, so that the dialog can always be dragged on, or
 * closed: the top is not let go above the window, and the left is kept in so far that the right
 * end of the title bar, with its close button, stays in view.
 */
export function draggedDialogPosition (
    start: FindDialogPosition,
    dx: number,
    dy: number,
    windowWidth: number,
    windowHeight: number,
    dialogWidth: number,
    headerHeight: number,
): FindDialogPosition {
    const left = Math.round(start.left + dx)
    const top = Math.round(start.top + dy)
    // the left edge may go out as far as leaves the end of the title bar in view
    const minLeft = FIND_DIALOG_EDGE_GAP - (dialogWidth - MIN_VISIBLE_HEADER)
    const maxLeft = Math.max(minLeft, windowWidth - MIN_VISIBLE_HEADER)
    const minTop = FIND_DIALOG_EDGE_GAP
    const maxTop = Math.max(minTop, windowHeight - headerHeight - FIND_DIALOG_EDGE_GAP)
    return {
        left: Math.min(Math.max(left, minLeft), maxLeft),
        top: Math.min(Math.max(top, minTop), maxTop),
    }
}

/** The key the dialog's place is kept under between runs */
export const FIND_DIALOG_POSITION_KEY = 'terminalFindDialogPosition'

/** The place the dialog was left at, if one was kept and still makes sense in a window of this size */
export function loadDialogPosition (storage: Storage, windowWidth: number, windowHeight: number): FindDialogPosition | null {
    try {
        const stored: unknown = JSON.parse(storage.getItem(FIND_DIALOG_POSITION_KEY) ?? 'null')
        if (stored && typeof stored === 'object') {
            const { left, top } = stored as { left?: unknown, top?: unknown }
            if (typeof left === 'number' && Number.isFinite(left) && typeof top === 'number' && Number.isFinite(top)) {
                // a place from a bigger window is pulled back in
                return {
                    left: Math.min(left, Math.max(FIND_DIALOG_EDGE_GAP, windowWidth - MIN_VISIBLE_HEADER)),
                    top: Math.min(Math.max(top, FIND_DIALOG_EDGE_GAP), Math.max(FIND_DIALOG_EDGE_GAP, windowHeight - 60)),
                }
            }
        }
    } catch {
        // nothing usable was stored; the default place will do
    }
    return null
}

export function saveDialogPosition (storage: Storage, position: FindDialogPosition): void {
    try {
        storage.setItem(FIND_DIALOG_POSITION_KEY, JSON.stringify(position))
    } catch {
        // the place will last this run only
    }
}
