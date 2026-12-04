import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import type { SelectorOption, SelectorService, TranslateService } from 'tabby-core'

/** The baud rates on the list. Others can be typed in: whatever else a device wants */
export const BAUD_RATES = [
    110, 150, 300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 500000,
    921600, 1000000, 1500000, 2000000,
]

/** Above this a number is not a baud rate, whatever was typed into the box */
const MAX_BAUD_RATE = 10_000_000

/** The part of a serialport stream that changing the rate needs, so that tests can pass a stand-in */
export interface RateChanger {
    readonly isOpen: boolean
    update: (options: { baudRate: number }, callback: (error: Error | null | undefined) => void) => void
}

/**
 * Changes the rate of an open port. A port that cannot do the new rate is left as it was and the
 * caller is told: the failure is taken through the callback, where leaving it to the port would have
 * it come as an error event, which ends the session.
 */
export function changePortBaudRate (port: RateChanger, baudRate: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (!port.isOpen) {
            reject(new Error('The port is not open'))
            return
        }
        port.update({ baudRate }, error => {
            if (error) {
                reject(error instanceof Error ? error : new Error(String(error)))
            } else {
                resolve()
            }
        })
    })
}

/** The baud rate in what was typed, or null when it is not one */
export function parseBaudRate (text: string): number | null {
    const value = Number(String(text).trim())
    if (!Number.isInteger(value) || value <= 0 || value > MAX_BAUD_RATE) {
        return null
    }
    return value
}

/** The rates on the list, least first: the known ones, and the one in use when it is not among them */
export function baudRateChoices (current?: number | null): number[] {
    const rates = new Set(BAUD_RATES)
    if (current) {
        rates.add(current)
    }
    return [...rates].sort((a, b) => a - b)
}

/**
 * Lets the user pick a baud rate: one of the known ones, or any other typed into the box. The
 * list marks the rate in use. What is not a rate, and dismissing the list, give null.
 */
export function pickBaudRate (selector: SelectorService, translate: TranslateService, current?: number | null): Promise<number | null> {
    return new Promise<number | null>(resolve => {
        let settled = false
        const settle = (rate: number | null): void => {
            if (!settled) {
                settled = true
                resolve(rate)
            }
        }
        const custom: SelectorOption<number> = {
            name: '',
            // offered once something is typed that no known rate matches, with what was typed in it
            freeInputPattern: translate.instant(_('Other rate: %s')),
            freeInputEquivalent: '',
            weight: -1,
            callback: filter => { settle(parseBaudRate(filter)) },
        }
        const choices: SelectorOption<number>[] = baudRateChoices(current).map(rate => ({
            name: rate.toString(),
            description: rate === current ? '✓' : undefined,
            result: rate,
            weight: rate,
        }))
        selector.show<number>(translate.instant(_('Baud rate')), [...choices, custom]).then(rate => {
            if (typeof rate === 'number') {
                settle(rate)
                return
            }
            // The free entry was taken: it comes back with nothing, and says what was typed a
            // moment later. Nothing coming is a list that gave no rate after all.
            setTimeout(() => settle(null), 100)
        }, () => settle(null))
    })
}
