/**
 * How long after a menu is closed the release of the right button is taken to be the end of the
 * click that closed it. The page is told that the menu is closed as soon as the button goes down;
 * the button comes up a click later.
 */
export const CLOSED_JUST_NOW_MS = 500

/** A point in the page, as a mouse event tells of it */
export interface PagePoint {
    clientX: number
    clientY: number
}

/**
 * Knows the click by which a menu was dismissed. While a menu of the system's is open, Chromium
 * takes a press made elsewhere in the window, closes the menu with it, and tells the page nothing
 * of it on Linux, as other Linux programs do not either: a right click on another tab, meant to
 * open its menu, only closed the one that was open, and a second one was needed. The release of
 * that click comes to the page all the same, the menu being gone by then: the right button comes
 * up where no press in the page began. Told of presses, of releases and of menus opening and
 * closing, this says where such a click ended, that the right click it was be made there.
 */
export class MenuDismissedClick {
    private rightDown = false
    private closedAt: number|null = null

    constructor (
        private readonly dismissed: (at: PagePoint) => void,
        private readonly now: () => number = Date.now,
    ) { }

    /** The right button went down in the page */
    press (): void {
        this.rightDown = true
    }

    /** The right button came up at `at` */
    release (at: PagePoint): void {
        if (this.rightDown) {
            this.rightDown = false
            return
        }
        // begun by no press in the page: the end of the click that closed a menu, where one was
        // closed just now. Said once: the click that comes of it may end in the page too
        if (this.closedAt !== null && this.now() - this.closedAt <= CLOSED_JUST_NOW_MS) {
            this.closedAt = null
            this.dismissed(at)
        }
    }

    /**
     * A menu was opened. The press of the click that opened it was seen by the page, and its
     * release is taken by the menu where it comes late: neither is a click that closed anything.
     */
    menuOpened (): void {
        this.rightDown = false
        this.closedAt = null
    }

    /** The menu was closed */
    menuClosed (): void {
        this.closedAt = this.now()
    }
}
