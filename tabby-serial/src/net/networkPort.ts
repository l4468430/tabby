// Where a serial device is when it is not on this machine: at an RFC 2217 server, written as an
// address. Nothing of Node or of the app is needed here.

/** What a port on another machine is written as in a profile: this, then the address */
export const NETWORK_PORT_PREFIX = 'rfc2217://'

export interface NetworkSerialTarget {
    host: string
    port: number
}

/** How the flow of data is kept in check on a port */
export type FlowControl = 'none' | 'xonxoff' | 'hardware'

/** Why a port on another machine could not be reached, went away, or would not do as asked */
export type NetworkPortFailure =
    /** nothing listens at the address */
    | 'refused'
    /** no way leads to the address */
    | 'unreachable'
    /** it did not answer in time */
    | 'timeout'
    /** there is no such host */
    | 'host'
    /** the server closed the connection */
    | 'closed'
    /** the server wants a word, and none was given */
    | 'word'
    /** the server speaks no RFC 2217: only the data goes over, nothing of the port is set from here */
    | 'unsupported'
    /** the server would not do as asked */
    | 'rejected'

/** What the server was asked to change when it would not */
export type NetworkRefused = 'baudRate' | 'dtr' | 'rts' | 'brk'

/** A failure of a port on another machine, with its cause sorted out */
export class NetworkPortError extends Error {
    constructor (
        public readonly reason: NetworkPortFailure,
        message: string,
        /** What the server had when it would not do as asked, otherwise nothing */
        public readonly kept: number | string | null = null,
        /** What was asked for when the server would not do as asked */
        public readonly what: NetworkRefused | null = null,
    ) {
        super(message)
        this.name = 'NetworkPortError'
    }
}

/** Why a connection did not come about, from the code the system gave for it */
export function networkFailureOf (code: string | undefined): NetworkPortFailure {
    switch (code) {
        case 'ECONNREFUSED': return 'refused'
        case 'ETIMEDOUT':
        case 'ESOCKTIMEDOUT': return 'timeout'
        case 'ENOTFOUND':
        case 'EAI_AGAIN':
        case 'EAI_NONAME':
        case 'EAI_NODATA':
        case 'EAI_FAIL': return 'host'
        case 'EHOSTUNREACH':
        case 'ENETUNREACH':
        case 'ENETDOWN':
        case 'EHOSTDOWN': return 'unreachable'
        default: return 'closed'
    }
}

const MAX_PORT = 65535

/** A host as it is written in an address: a name without spaces or slashes, or an IPv6 address in brackets, its zone allowed */
function hostOf (text: string): string | null {
    if (/^\[[^\[\]]+\]$/.test(text)) {
        return text.slice(1, -1)
    }
    if (!/^[^\s/[\]:@]+$/.test(text)) {
        return null
    }
    return text
}

/** The address in `text`, as `host:port`; null when it is not one */
export function parseSerialAddress (text: string): NetworkSerialTarget | null {
    const trimmed = text.trim()
    const at = trimmed.lastIndexOf(':')
    if (at < 0) {
        return null
    }
    const host = hostOf(trimmed.slice(0, at))
    const portText = trimmed.slice(at + 1)
    const port = /^\d+$/.test(portText) ? Number(portText) : 0
    if (!host || !port || port > MAX_PORT) {
        return null
    }
    return { host, port }
}

/** Whether a port names one on another machine */
export function isNetworkPort (port: string | null | undefined): boolean {
    return !!port?.trim().toLowerCase().startsWith(NETWORK_PORT_PREFIX)
}

/** The target a port names, or null when it is a port of this machine */
export function parseNetworkPort (port: string | null | undefined): NetworkSerialTarget | null {
    if (!isNetworkPort(port)) {
        return null
    }
    return parseSerialAddress(port!.trim().slice(NETWORK_PORT_PREFIX.length))
}

/** Whether a port names one on another machine altogether, with a host and a port to connect to */
export function isWholeNetworkPort (port: string | null | undefined): boolean {
    return parseNetworkPort(port) !== null
}

/** The port of a profile for a target on another machine */
export function networkPortName (target: NetworkSerialTarget): string {
    const host = target.host.includes(':') ? `[${target.host}]` : target.host
    return `${NETWORK_PORT_PREFIX}${host}:${target.port}`
}

/**
 * The address of a port on another machine as it is shown: `host:port`, as written even where it
 * is not a whole one yet; null for a port of this machine.
 */
export function networkPortLabel (port: string | null | undefined): string | null {
    if (!isNetworkPort(port)) {
        return null
    }
    return port!.trim().slice(NETWORK_PORT_PREFIX.length)
}

/** A port as it is shown in a title: the address for one on another machine, the name as it is otherwise */
export function serialPortLabel (port: string | null | undefined): string | null | undefined {
    return networkPortLabel(port) ?? port
}

/** The host and the port of the address as they are written, the way the editor has them; null for a port of this machine */
export function networkPortParts (port: string | null | undefined): { host: string, port: string } | null {
    if (!isNetworkPort(port)) {
        return null
    }
    const address = port!.trim().slice(NETWORK_PORT_PREFIX.length)
    const at = address.lastIndexOf(':')
    if (at < 0) {
        return { host: address, port: '' }
    }
    const host = address.slice(0, at)
    return {
        host: host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host,
        port: address.slice(at + 1),
    }
}

/** The port of a profile for the host and the port the editor has, as they are written there */
export function networkPortOfParts (host: string, port: string | number): string {
    // brackets typed around the host are not the editor's to keep: they go where the address needs them
    const text = host.trim().replace(/^\[|\]$/g, '')
    return `${NETWORK_PORT_PREFIX}${text.includes(':') ? `[${text}]` : text}:${String(port).trim()}`
}

/**
 * The port on another machine that what was typed in the profile picker names, if it does: the
 * address with its prefix, or bare with a dot or in brackets, as `192.168.1.10:2217`. A name
 * without a dot is not taken for a host, as `ttyUSB0:9600` is a port and a baud rate.
 */
export function networkTargetOf (query: string): NetworkSerialTarget | null {
    const trimmed = query.trim()
    if (isNetworkPort(trimmed)) {
        return parseNetworkPort(trimmed)
    }
    const address = parseSerialAddress(trimmed)
    if (!address) {
        return null
    }
    // the brackets count too, as the host comes out of them without a dot of its own
    return trimmed.includes('.') || trimmed.startsWith('[') ? address : null
}

/** What a quick connect says of a port on another machine: its address, and the baud rate when one follows an @ */
export function networkQuickConnect (query: string): { target: NetworkSerialTarget, baudrate: number | null } | null {
    const trimmed = query.trim()
    const baudAt = isNetworkPort(trimmed) ? trimmed.indexOf('@', NETWORK_PORT_PREFIX.length) : -1
    if (baudAt >= 0) {
        const target = networkTargetOf(trimmed.slice(0, baudAt))
        if (!target) {
            return null
        }
        const baudText = trimmed.slice(baudAt + 1)
        return { target, baudrate: /^\d+$/.test(baudText) && Number(baudText) > 0 ? Number(baudText) : null }
    }
    const target = networkTargetOf(trimmed)
    return target ? { target, baudrate: null } : null
}
