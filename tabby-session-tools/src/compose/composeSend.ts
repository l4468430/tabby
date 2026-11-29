/** Where a compose bar text goes */
export type ComposeSendScope = 'pane' | 'broadcast' | 'all'

/**
 * What the session receives for a compose bar text: the whole text as one write, each line ended
 * with a carriage return; or, line by line, one write per non-empty line.
 */
export function composePayloads (text: string, lineByLine: boolean): string[] {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    if (!lineByLine || lines.length === 1) {
        return [lines.join('\r') + '\r']
    }
    return lines.filter(line => line.trim()).map(line => line + '\r')
}

/** How long to wait before each payload when sending line by line, in milliseconds */
export function composeDelays (payloads: string[], lineByLine: boolean, lineDelayMs: number): number[] {
    const delay = Number.isFinite(lineDelayMs) && lineDelayMs > 0 ? lineDelayMs : 0
    return payloads.map((_, index) => lineByLine && index > 0 ? delay * index : 0)
}
