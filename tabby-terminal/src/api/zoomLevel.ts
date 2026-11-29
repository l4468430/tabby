import { Subject } from 'rxjs'

/** The lowest and highest zoom level, in steps: the font is scaled by 1.1 to the power of the level */
export const ZOOM_MIN = -5
export const ZOOM_MAX = 8

/** Keeps a zoom level within the limits; anything that is not a number becomes the default level */
export function clampZoomLevel (level: number): number {
    if (!Number.isFinite(level)) {
        return 0
    }
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(level)))
}

/** Tells every terminal tab about a new zoom level */
export const zoomLevelChanged = new Subject<number>()

/** How much wheel movement makes one zoom level */
const WHEEL_STEP = 100
/** Wheel movements further apart than this belong to separate gestures */
const WHEEL_IDLE_MS = 200

/**
 * Turns wheel movements into zoom levels: one level per 100 pixels, so that a mouse notch is one
 * level and a touchpad, which reports many small movements, does not race through the levels.
 */
export class WheelZoomSteps {
    private pending = 0
    private idleTimer: ReturnType<typeof setTimeout> | null = null

    /** Adds a wheel movement and returns how many levels to zoom: positive is larger, negative is smaller */
    push (deltaY: number): number {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer)
        }
        this.idleTimer = setTimeout(() => {
            this.pending = 0
            this.idleTimer = null
        }, WHEEL_IDLE_MS)
        // a change of direction starts a new movement
        if (Math.sign(deltaY) !== Math.sign(this.pending)) {
            this.pending = 0
        }
        this.pending += deltaY
        let steps = 0
        while (this.pending <= -WHEEL_STEP) {
            this.pending += WHEEL_STEP
            steps++
        }
        while (this.pending >= WHEEL_STEP) {
            this.pending -= WHEEL_STEP
            steps--
        }
        return steps
    }
}
