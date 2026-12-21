import type { SerialPortInfo } from './api'

/**
 * How often the ports are looked for again while a list of them is being shown. Listing them takes
 * a few milliseconds on Windows and half a second on a Linux machine with many tty devices, and a
 * device plugged in is in the list within a second or so.
 */
export const PORT_WATCH_INTERVAL = 1000

/**
 * How long what was found of the ports is taken as what there is by what asks for the ports as
 * they are known, see `foundPorts`.
 */
export const PORTS_KNOWN_LIFETIME = 2000

/** Whether two lists tell of the same ports, the same way, in the same order */
export function samePorts (a: SerialPortInfo[], b: SerialPortInfo[]): boolean {
    return a.length === b.length && a.every((port, i) => port.name === b[i].name && port.description === b[i].description)
}

/** What looks for the ports, one look at a time, and keeps what was found */
export interface PortsFound {
    /** The ports as last found, and null before anything was */
    last: SerialPortInfo[] | null

    /**
     * Looks the ports up and gives what is found. A look going on already is waited for, not begun
     * again, whoever asks. What it throws is thrown to everyone asking.
     */
    look: () => Promise<SerialPortInfo[]>

    /**
     * The ports as last found, given at once where anything was: nothing is waited for. What was
     * found longer ago than `lifetimeMs` is given as it is, and looked for again meanwhile. Nothing
     * found yet, the look is waited for.
     */
    known: (lifetimeMs: number) => Promise<SerialPortInfo[]>
}

/** What `list` answers, as a promise: what it throws on the spot is as a promise that is thrown */
function asked (list: () => Promise<SerialPortInfo[]>): Promise<SerialPortInfo[]> {
    try {
        return Promise.resolve(list())
    } catch (err) {
        return Promise.reject(err)
    }
}

/**
 * Keeps what was found of the ports and looks for them, one look at a time, for whoever asks: the
 * profiles are asked for whenever a menu opens, twice over for the menu of a tab, and each asks
 * for the ports, which take half a second to list on a Linux machine with many tty devices.
 * `changed` is told of what a look found wherever it is not what was known before, the first
 * finding included, once the finding is what is known: whoever is told may ask for the ports as
 * they are known, and is given what they were just told.
 */
export function foundPorts (
    list: () => Promise<SerialPortInfo[]>,
    changed: (ports: SerialPortInfo[]) => void,
): PortsFound {
    let last: SerialPortInfo[] | null = null
    let foundAt = 0
    let looking: Promise<SerialPortInfo[]> | null = null
    const look = (): Promise<SerialPortInfo[]> => {
        if (looking) {
            return looking
        }
        // set free once the asking is over, come what may: the next look is begun then, not before
        const over = (): void => { looking = null }
        looking = asked(list).then(ports => {
            over()
            const wasKnown = last !== null && samePorts(last, ports)
            last = ports
            foundAt = Date.now()
            if (!wasKnown) {
                changed(ports)
            }
            return ports
        }, err => {
            over()
            throw err
        })
        return looking
    }
    return {
        get last (): SerialPortInfo[] | null {
            return last
        },
        look,
        known: async lifetimeMs => {
            if (last === null) {
                return look()
            }
            if (Date.now() - foundAt > lifetimeMs) {
                // what it throws is thrown to nobody: the ports as they were known are given
                look().catch(() => null)
            }
            return last
        },
    }
}
