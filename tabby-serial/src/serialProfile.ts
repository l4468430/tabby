// What a serial profile says of where its port is — on this machine, or on another — and what a
// quick connect asks for. Nothing of the app is needed here, so that it can be gone through alone.
import { NETWORK_PORT_PREFIX, isNetworkPort, networkPortLabel, networkPortName, networkQuickConnect } from './net/networkPort'

/** The id of the profile a new one for a port on another machine is made from */
export const NETWORK_TEMPLATE_ID = 'serial:network'

/** What such a profile has for its port until an address is given: the writing that says the port is on another machine, and nothing more */
export const NETWORK_PORT_EMPTY = NETWORK_PORT_PREFIX

/**
 * Whether a profile is of a port on another machine: it says so in its port — or it is the one
 * new ones of such ports are made from, which says which yet.
 */
export function profileIsNetwork (id: string | undefined, port: string | null | undefined): boolean {
    return id === NETWORK_TEMPLATE_ID || isNetworkPort(port)
}

/** The baud rate a quick connect for a port on another machine opens with where it names none */
export const QUICK_CONNECT_BAUD = 115200

/** The port and the rate a network profile is opened with, for what was typed in the quick connect; null when that names no port on another machine */
export function networkProfileFor (query: string): { port: string, baudrate: number } | null {
    const found = networkQuickConnect(query)
    if (!found) {
        return null
    }
    return { port: networkPortName(found.target), baudrate: found.baudrate ?? QUICK_CONNECT_BAUD }
}

/** What the quick connect writes for a profile of a port on another machine; null when the profile is not of one */
export function networkQuickConnectString (port: string | null | undefined, baudrate: number | null | undefined): string | null {
    const address = networkPortLabel(port)
    if (address === null) {
        return null
    }
    // the rate is said only where it is not the one a quick connect opens with anyway
    return `${NETWORK_PORT_PREFIX}${address}${baudrate && baudrate !== QUICK_CONNECT_BAUD ? `@${baudrate}` : ''}`
}
