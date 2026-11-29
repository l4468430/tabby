function pad (value: number, width: number): string {
    return String(value).padStart(width, '0')
}

function dateToken (token: string, date: Date): string|null {
    switch (token) {
        case 'YYYY': return pad(date.getFullYear(), 4)
        case 'YY': return pad(date.getFullYear() % 100, 2)
        case 'MM': return pad(date.getMonth() + 1, 2)
        case 'DD': return pad(date.getDate(), 2)
        case 'HH': return pad(date.getHours(), 2)
        case 'hh': return pad(date.getHours() % 12 || 12, 2)
        case 'mm': return pad(date.getMinutes(), 2)
        case 'ss': return pad(date.getSeconds(), 2)
        case 'SSS': return pad(date.getMilliseconds(), 3)
        default: return null
    }
}

/** The Xshell-style spellings of the date tokens */
const PERCENT_TOKENS: Record<string, string> = {
    Y: 'YYYY',
    y: 'YY',
    m: 'MM',
    d: 'DD',
    H: 'HH',
    I: 'hh',
    M: 'mm',
    S: 'ss',
    L: 'SSS',
}

const BARE_TOKENS = ['YYYY', 'SSS', 'YY', 'MM', 'DD', 'HH', 'hh', 'mm', 'ss']

/**
 * Expands the Xshell-style date tokens (`%Y`, `%m`, `%d`, `%H`, `%M`, `%S`, ...) in a string.
 * `%%` becomes a literal `%`. Plain letters are left alone, so this is safe for file names.
 */
export function expandPercentDateTokens (input: string, date: Date): string {
    let out = ''
    let i = 0
    while (i < input.length) {
        const char = input[i]
        if (char === '%' && i + 1 < input.length) {
            const next = input[i + 1]
            if (next === '%') {
                out += '%'
                i += 2
                continue
            }
            const mapped = PERCENT_TOKENS[next]
            if (mapped) {
                out += dateToken(mapped, date)
                i += 2
                continue
            }
        }
        out += char
        i++
    }
    return out
}

/**
 * Formats a date for display.
 *
 * Tokens: `YYYY YY MM DD HH hh mm ss SSS` (hours are 24-based unless `hh` is used),
 * plus the Xshell-style `%Y %m %d %H %M %S`. Everything else is copied as is.
 */
export function formatTimestamp (format: string, date: Date = new Date()): string {
    const withPercent = expandPercentDateTokens(format, date)
    let out = ''
    let i = 0
    while (i < withPercent.length) {
        let token: string|null = null
        for (const candidate of BARE_TOKENS) {
            if (withPercent.startsWith(candidate, i)) {
                token = candidate
                break
            }
        }
        if (token) {
            out += dateToken(token, date)
            i += token.length
        } else {
            out += withPercent[i]
            i++
        }
    }
    return out
}
