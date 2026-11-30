// The per-port profiles carry only the port name, and a rate picked in the baud rate prompt is
// not written back to them, so without this every new tab for a port asks for the rate again.
// Kept in localStorage rather than in the config: COM ports are local to the machine, and the
// config may be synced to other ones.
const STORAGE_KEY = 'serialLastBaudRates'

/** The part of localStorage this uses, so that tests can pass a plain object */
export interface BaudRateStorage {
    getItem: (key: string) => string | null
    setItem: (key: string, value: string) => void
}

function isBaudRate (rate: unknown): rate is number {
    return typeof rate === 'number' && Number.isInteger(rate) && rate > 0
}

/** The stored data, or `null` when it cannot be read */
function readStored (storage: BaudRateStorage): unknown {
    try {
        return JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}')
    } catch {
        // Unreadable: start over instead of failing every serial connection
        return null
    }
}

/** The baud rate each port was last opened with, by port name */
export function loadLastBaudRates (storage: BaudRateStorage): Record<string, number> {
    const rates: Record<string, number> = {}
    const stored = readStored(storage)
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
        return rates
    }
    for (const [port, rate] of Object.entries(stored)) {
        if (isBaudRate(rate)) {
            rates[port] = rate
        }
    }
    return rates
}

/** Records the baud rate a port was opened with. What cannot be used as a rate is left out. */
export function rememberBaudRate (storage: BaudRateStorage, port: string, baudrate: number): void {
    if (!port || !isBaudRate(baudrate)) {
        return
    }
    const rates = loadLastBaudRates(storage)
    rates[port] = baudrate
    storage.setItem(STORAGE_KEY, JSON.stringify(rates))
}
