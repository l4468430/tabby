import { serialPortLabel } from './net/networkPort'

/**
 * The name a serial connection goes by: its port, as on the device; for a port on another machine,
 * its address there. The manufacturer and the device instance path the driver reports (e.g.
 * "Prolific 7&24E76EFA8&83") say nothing about which plug to look at, so they are only kept as a
 * description.
 */
export function serialPortTitle (port: string | null | undefined, baudrate: number | null | undefined): string {
    const name = serialPortLabel(port)?.trim() ?? ''
    return name && baudrate ? `${name} @ ${baudrate}` : name
}

/**
 * What to say about a serial port besides its name. Windows reports the device instance path
 * (e.g. "7&24E76EFA&0&3") as the serial number; it identifies the plug, not the device, and is
 * of no use to anyone looking at a tab title, so it is left out. A real serial number is kept.
 */
export function describeSerialPort (manufacturer?: string | null, serialNumber?: string | null): string | undefined {
    const parts = [
        (manufacturer ?? '').trim(),
        (serialNumber ?? '').trim(),
    ].filter(part => part && !part.includes('&'))
    return parts.join(' ').trim() || undefined
}
