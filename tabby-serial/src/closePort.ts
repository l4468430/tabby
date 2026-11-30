// A serial port belongs to one handle at a time, and close() only starts closing it: the port
// is closed once close() calls back. Opening it earlier fails on Windows with "permission
// denied", which is what a reconnect did: the new session opened the port while the previous
// one was still closing it.

/** How long to wait for a port to close. A driver that never reports it must not hang every reconnect. */
export const PORT_CLOSE_TIMEOUT = 2000

/** What closing needs of a serial port */
export interface ClosablePort {
    readonly isOpen: boolean
    close: (callback: () => void) => void
}

/**
 * Closes the port and resolves once it is closed, or once `timeoutMs` has passed. Never rejects:
 * a port that could not be closed is not closed either way, and the caller has to move on.
 */
export function closeSerialPort (port: ClosablePort|null|undefined, timeoutMs = PORT_CLOSE_TIMEOUT): Promise<void> {
    if (!port?.isOpen) {
        return Promise.resolve()
    }
    return new Promise(resolve => {
        const timer = setTimeout(resolve, timeoutMs)
        const closed = () => {
            clearTimeout(timer)
            resolve()
        }
        try {
            // With a callback, a failed close is reported there instead of as an 'error' event
            port.close(closed)
        } catch {
            closed()
        }
    })
}
