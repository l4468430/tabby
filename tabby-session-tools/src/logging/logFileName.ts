import * as os from 'os'
import * as path from 'path'
import { expandPercentDateTokens, formatTimestamp } from './timestamp'

/** What the variables in a log file name pattern are resolved against */
export interface LogFileNameContext {
    /** Profile name */
    name: string
    /** Profile type, e.g. `ssh` */
    type: string
    /** Remote host, serial device name, or the local machine name */
    host: string
    /** Remote user name, or the local user */
    user: string
    /** Remote port, or the serial baud rate */
    port: string
    date: Date
}

const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g

/** Replaces everything a file name must not contain; never returns an empty string */
export function sanitizeFileNamePart (part: string): string {
    const cleaned = part.replace(INVALID_CHARS, '_').replace(/[. ]+$/, '').trim()
    return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : '_'
}

/** Expands `~`; relative directories are resolved against the home directory */
export function resolveLogDirectory (directory: string): string {
    const home = os.homedir()
    let dir = directory.trim()
    if (dir === '~') {
        dir = home
    } else if (dir.startsWith('~/') || dir.startsWith('~\\')) {
        dir = path.join(home, dir.slice(2))
    }
    return path.isAbsolute(dir) ? path.normalize(dir) : path.resolve(home, dir)
}

function expandVariables (segment: string, ctx: LogFileNameContext): string {
    const variables: Record<string, string> = {
        name: ctx.name,
        type: ctx.type,
        host: ctx.host,
        user: ctx.user,
        port: ctx.port,
        date: formatTimestamp('YYYYMMDD', ctx.date),
        time: formatTimestamp('HHmmss', ctx.date),
        year: formatTimestamp('YYYY', ctx.date),
        month: formatTimestamp('MM', ctx.date),
        day: formatTimestamp('DD', ctx.date),
        hour: formatTimestamp('HH', ctx.date),
        minute: formatTimestamp('mm', ctx.date),
        second: formatTimestamp('ss', ctx.date),
    }
    return segment.replace(/\{([a-z]+)\}/g, (match, key: string) => variables[key] ?? match)
}

/** Expands one path segment of a pattern: variables, Xshell-style `%n` and date tokens, then sanitizes */
export function expandLogFileNamePart (part: string, ctx: LogFileNameContext): string {
    const nameMarker = '\u0001'
    const expanded = expandPercentDateTokens(part.replace(/%n/g, nameMarker), ctx.date)
        .replace(/\u0001/g, ctx.name)
    return sanitizeFileNamePart(expandVariables(expanded, ctx))
}

/**
 * Builds the log file path from a directory and a pattern.
 *
 * The pattern may contain variables (`{name}`, `{host}`, `{date}`, ...), Xshell-style tokens
 * (`%n`, `%Y%m%d`) and subdirectories. `.log` is appended when the name has no extension.
 */
export function buildLogFilePath (directory: string, pattern: string, ctx: LogFileNameContext): string {
    const parts = pattern.split(/[\\/]+/).map(part => expandLogFileNamePart(part, ctx))
    let fileName = parts.pop()!
    if (!/\.[A-Za-z0-9]+$/.test(fileName)) {
        fileName += '.log'
    }
    return path.join(resolveLogDirectory(directory), ...parts, fileName)
}

/** Derives the file name context from a terminal profile */
export function logFileNameContextFromProfile (profile: { name: string, type: string, options?: any }, date: Date = new Date()): LogFileNameContext {
    const options: Record<string, unknown> = profile.options ?? {}
    /** A profile option as text; missing options are empty */
    const option = (name: string): string => {
        const value = options[name]
        return value === undefined || value === null ? '' : String(value)
    }
    let host = ''
    let user = ''
    let port = ''
    switch (profile.type) {
        case 'ssh':
            host = option('host')
            user = option('user')
            port = option('port')
            break
        case 'serial':
            host = path.basename(option('port'))
            port = option('baudrate')
            break
        case 'telnet':
            host = option('host')
            port = option('port')
            break
        default:
            host = os.hostname()
            try {
                user = os.userInfo().username
            } catch {
                user = ''
            }
    }
    return {
        name: profile.name,
        type: profile.type,
        host,
        user,
        port,
        date,
    }
}
