// Where a shared port can be reached from once it listens: on this machine, or from other machines
// too.
import { networkInterfaces } from 'os'

/**
 * The addresses of this machine that other machines can reach it at: IPv4, and not the loopback.
 * Said with the port when the port is shared on every network, as `0.0.0.0` says nothing of where.
 */
export function lanAddresses (found: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
    const addresses: string[] = []
    for (const entries of Object.values(found)) {
        for (const entry of entries ?? []) {
            // Node gives the family as a name, and gave it as a number before
            const family = entry.family as unknown as string | number
            if ((family === 'IPv4' || family === 4) && !entry.internal) {
                addresses.push(entry.address)
            }
        }
    }
    return addresses
}

/** Whether a port listening at that address can be reached from other machines */
export function listensBeyondThisMachine (host: string): boolean {
    const text = host.trim().toLowerCase()
    return !(text === '' || text === '127.0.0.1' || text === 'localhost' || text === '::1')
}

/**
 * Whether what was typed can be an address to listen at: a number and dots, a name, or an IPv6
 * address — anything but nothing, and anything without a space or a slash in it.
 */
export function isListenAddress (text: string): boolean {
    return /^[^\s/[\]:@]+$/.test(text.trim()) || /^\[[^\[\]]+\]$/.test(text.trim())
}
