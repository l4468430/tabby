import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import type { NetworkPortFailure } from './net/networkPort'

/** Why a serial port could not be opened: one of this machine, or one on another */
export type SerialOpenFailure = 'missing' | 'busy' | 'denied' | 'io' | 'unknown' | NetworkPortFailure

/** An open failure with its cause sorted out, so the message can say what to do about it */
export class SerialOpenError extends Error {
    constructor (public readonly reason: SerialOpenFailure, message: string, public readonly cause: unknown) {
        super(message)
        this.name = 'SerialOpenError'
    }
}

/** The error's code and message as one line of text */
function describe (error: unknown): string {
    if (error instanceof Error) {
        const code = (error as { code?: unknown }).code
        return code ? `${String(code)} ${error.message}` : error.message
    }
    return String(error ?? '')
}

const isWindows = /^(win|windows)/i.test(process.platform)

/**
 * Tells why a serial port could not be opened from what the driver library reports.
 *
 * The native binding passes on strerror() text ("Error: No such file or directory, cannot open
 * /dev/ttyUSB0") without an error code, so the text is what there is to go by.
 *
 * Windows reports a port that another program has open as "Access denied" (ERROR_ACCESS_DENIED,
 * which it shares with a real permission problem). So on Windows, access denied on a port that
 * exists means it is in use; `portExists` says whether it does, `onWindows` where this runs.
 */
export function classifySerialOpenError (error: unknown, portExists: boolean | null = null, onWindows = isWindows): SerialOpenFailure {
    const text = describe(error).toLowerCase()
    if (/enoent|no such file|file not found|cannot find the file|system cannot find/.test(text)) {
        return 'missing'
    }
    if (/ebusy|resource busy|device is busy|already open|cannot lock port/.test(text)) {
        return 'busy'
    }
    if (/eacces|eperm|permission denied|operation not permitted|access is denied|access denied/.test(text)) {
        return portExists === true && onWindows ? 'busy' : 'denied'
    }
    if (/eio|input\/output error/.test(text)) {
        return 'io'
    }
    return 'unknown'
}

/** COM port names as Windows spells them in different places ("COM11", "\\\\.\\COM11", "com11") */
export function sameSerialPort (a: string|null|undefined, b: string|null|undefined): boolean {
    const normalize = (name: string): string => name.replace(/^\\\\\.\\/, '').toUpperCase()
    return !!a && !!b && normalize(a) === normalize(b)
}

/**
 * What to do about a port on another machine not being reached, or going, for each cause;
 * `{port}` stands for the address of the port there.
 */
export const NETWORK_OPEN_FAILURE_HINTS: Record<NetworkPortFailure, string> = {
    refused: _('{port} refused the connection. Nothing listens there: check the address and the port, and that the serial server is running.'),
    unreachable: _('{port} cannot be reached from this machine. Check the network.'),
    timeout: _('{port} did not answer in time. Check the network, the address and the port.'),
    host: _('The host of {port} is not found. Check the address.'),
    closed: _('{port} closed the connection.'),
    word: _('{port} asks for a word, and the one in the profile is not it — or there is none.'),
    unsupported: _('{port} speaks no RFC 2217: the data goes over, but the baud rate and the lines cannot be set from here.'),
    rejected: _('{port} would not do as asked.'),
}

/** Whether an open failure is of a port on another machine */
export function isNetworkFailure (reason: SerialOpenFailure): reason is NetworkPortFailure {
    return reason in NETWORK_OPEN_FAILURE_HINTS
}

/** What to do about an open failure, for each cause; `{port}` stands for the device name, or for the address of a port on another machine */
export const SERIAL_OPEN_FAILURE_HINTS: Record<SerialOpenFailure, string|null> = {
    missing: _('{port} does not exist. Check that the device is plugged in and that it has this name.'),
    busy: _('{port} is in use by another program. Close it there and reconnect.'),
    denied: _('Opening {port}: permission denied. On Linux, add your user to the dialout group and log in again.'),
    io: _('{port} could not be opened: input/output error. Unplug the device, plug it in again and reconnect.'),
    unknown: null,
    ...NETWORK_OPEN_FAILURE_HINTS,
}
