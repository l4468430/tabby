import * as fs from 'fs'
import * as path from 'path'

/** What removing old logs needs of the file system; the system's own unless given */
export interface RetentionFs {
    readdir: (directory: string) => Promise<string[]>
    /** Of the link itself when the path is one: where it leads is not looked at */
    stat: (file: string) => Promise<{ isFile: boolean, isSymbolicLink: boolean, mtimeMs: number }>
    unlink: (file: string) => Promise<void>
}

export interface PruneLogsOptions {
    /** The directory the logs are kept in, and those under it */
    directory: string
    /** Days a log file is kept since it was last written; nothing is removed unless this is more than 0 */
    days: number
    /** The files loggers are writing now, which stay however old they look */
    open?: readonly string[]
    now?: Date
    fs?: RetentionFs
}

export interface PruneLogsResult {
    removed: string[]
    /** The log files looked at and kept */
    kept: number
    /** What could not be looked at or removed, and what was the matter */
    errors: { file: string, error: string }[]
}

const realFs: RetentionFs = {
    readdir: directory => fs.promises.readdir(directory),
    stat: async file => {
        const info = await fs.promises.lstat(file)
        return { isFile: info.isFile(), isSymbolicLink: info.isSymbolicLink(), mtimeMs: info.mtimeMs }
    },
    unlink: file => fs.promises.unlink(file),
}

/** Whether a file is one of the logs: the logs are written to files named so they end in `.log` */
export function isLogFile (name: string): boolean {
    return name.toLowerCase().endsWith('.log')
}

/** A path as the same file is named in two places: one way of writing it, and on Windows one case */
function sameFile (file: string): string {
    const normalized = path.normalize(file)
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

const whatMatters = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]

/**
 * Removes the logs older than `days`, each being a file named like a log under `directory`, that was
 * last written before then. Nothing else is touched: files named otherwise, directories, links to
 * elsewhere, and the files loggers are writing now. One file that will not go does not stop the
 * others, and is told of.
 */
export async function pruneLogs (options: PruneLogsOptions): Promise<PruneLogsResult> {
    const result: PruneLogsResult = { removed: [], kept: 0, errors: [] }
    if (!(options.days > 0)) {
        return result
    }
    const cutoff = (options.now ?? new Date()).getTime() - options.days * 86_400_000
    const io = options.fs ?? realFs
    const open = new Set((options.open ?? []).filter(Boolean).map(sameFile))

    /** What a directory holds, or null when it cannot be read; the matter is told of */
    const read = async (directory: string): Promise<string[] | null> => {
        try {
            return await io.readdir(directory)
        } catch (error) {
            result.errors.push({ file: directory, error: whatMatters(error) })
            return null
        }
    }
    /** Of a file as it stands, the link itself when it is one; null when it cannot be looked at */
    const look = async (file: string): Promise<{ isFile: boolean, isSymbolicLink: boolean, mtimeMs: number } | null> => {
        try {
            return await io.stat(file)
        } catch (error) {
            result.errors.push({ file, error: whatMatters(error) })
            return null
        }
    }

    const walk = async (directory: string): Promise<void> => {
        const names = await read(directory)
        if (!names) {
            return
        }
        for (const name of names) {
            const file = path.join(directory, name)
            const info = await look(file)
            if (!info) {
                continue
            }
            if (info.isSymbolicLink) {
                continue
            }
            if (!info.isFile) {
                // a file name pattern may hold subdirectories
                await walk(file)
                continue
            }
            if (!isLogFile(name)) {
                continue
            }
            if (open.has(sameFile(file)) || info.mtimeMs >= cutoff) {
                result.kept++
                continue
            }
            try {
                await io.unlink(file)
                result.removed.push(file)
            } catch (error) {
                result.errors.push({ file, error: whatMatters(error) })
            }
        }
    }
    await walk(options.directory)
    return result
}
