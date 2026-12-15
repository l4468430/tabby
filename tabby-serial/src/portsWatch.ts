import type { SerialPortInfo } from './api'

/**
 * How often the ports are looked for again while a list of them is being shown. Listing them takes
 * a few milliseconds, and a device plugged in is in the list within a second or so.
 */
export const PORT_WATCH_INTERVAL = 1000

/** Whether two lists tell of the same ports, the same way, in the same order */
export function samePorts (a: SerialPortInfo[], b: SerialPortInfo[]): boolean {
    return a.length === b.length && a.every((port, i) => port.name === b[i].name && port.description === b[i].description)
}

/**
 * Looks the ports up at once and again every `intervalMs`, and gives `changed` what was found
 * whenever it is not what was found before. A look still going on when the next one is due is not
 * begun again: the tick after looks. Nothing more is said once what this gave back is called.
 *
 * @returns what stops the looking
 */
export function watchPorts (
    list: () => Promise<SerialPortInfo[]>,
    intervalMs: number,
    changed: (ports: SerialPortInfo[]) => void,
): () => void {
    let last: SerialPortInfo[] | null = null
    let looking = false
    let stopped = false
    const look = async (): Promise<void> => {
        if (looking) {
            return
        }
        looking = true
        try {
            const ports = await list()
            // what was found is for whoever is looking, and nobody is any more
            if (!stopped && (last === null || !samePorts(last, ports))) {
                last = ports
                changed(ports)
            }
        } catch {
            // nothing was found this time: the next look may find them
        } finally {
            looking = false
        }
    }
    const timer = setInterval(look, intervalMs)
    look()
    return () => {
        stopped = true
        clearInterval(timer)
    }
}
