import type { QuickCommand } from '../api'

/** Which list a quick command is kept in: the one every session has, or a profile's own */
export type QuickCommandOwner = 'global' | 'profile'

/** Where a quick command is kept, and at what place in its list */
export interface QuickCommandPlace {
    owner: QuickCommandOwner
    index: number
}

/**
 * What tells a quick command apart from the others: everything it holds. The settings are read
 * through proxies, which are not the same objects from one reading to the next, so commands are
 * told apart by what they hold and not by which object they are.
 */
export function quickCommandKey (command: QuickCommand): string {
    return JSON.stringify([
        command.name,
        command.command,
        !!command.addNewLine,
        command.group ?? '',
        !!command.lineByLine,
        command.lineDelayMs ?? null,
        command.linePauses ?? null,
        command.scope ?? '',
    ])
}

/**
 * Where a quick command as it is listed for a session is kept, and at what place: in the list
 * every session has, or in the profile's own. Null when it is in neither.
 */
export function locateQuickCommand (
    global: readonly QuickCommand[],
    own: readonly QuickCommand[],
    command: QuickCommand,
): QuickCommandPlace | null {
    const key = quickCommandKey(command)
    const inGlobal = global.findIndex(item => quickCommandKey(item) === key)
    if (inGlobal >= 0) {
        return { owner: 'global', index: inGlobal }
    }
    const inOwn = own.findIndex(item => quickCommandKey(item) === key)
    return inOwn >= 0 ? { owner: 'profile', index: inOwn } : null
}

/**
 * The list with what stands at `index` moved `offset` places, as far as the list allows. The list
 * itself when nothing would move.
 */
export function moveAt<T> (list: readonly T[], index: number, offset: number): T[] {
    if (index < 0 || index >= list.length || !offset) {
        return list as T[]
    }
    const target = Math.min(list.length - 1, Math.max(0, index + offset))
    if (target === index) {
        return list as T[]
    }
    const next = [...list]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    return next
}

/**
 * The two lists with every one of `commands` taken out, each where it stands: a command that is in
 * both lists goes out of the list every session has first, as with one deleted at a time, so one
 * that is picked in both goes out of both. A list nothing was taken out of is given back as it is.
 */
export function withoutQuickCommands (
    global: readonly QuickCommand[],
    own: readonly QuickCommand[],
    commands: readonly QuickCommand[],
): { global: QuickCommand[], own: QuickCommand[], removed: number } {
    let nextGlobal = global as QuickCommand[]
    let nextOwn = own as QuickCommand[]
    let removed = 0
    for (const command of commands) {
        const key = quickCommandKey(command)
        const inGlobal = nextGlobal.findIndex(item => quickCommandKey(item) === key)
        if (inGlobal >= 0) {
            nextGlobal = nextGlobal.filter((_item, index) => index !== inGlobal)
            removed++
            continue
        }
        const inOwn = nextOwn.findIndex(item => quickCommandKey(item) === key)
        if (inOwn >= 0) {
            nextOwn = nextOwn.filter((_item, index) => index !== inOwn)
            removed++
        }
    }
    return { global: nextGlobal, own: nextOwn, removed }
}
