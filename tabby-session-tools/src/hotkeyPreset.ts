import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import type { ConfigService, HotkeyDescription, HotkeysService } from 'tabby-core'

/** A hotkey's strokes: one stroke, or alternatives (each a stroke or a sequence of strokes) */
export type Strokes = string | (string | string[])[]

/** The hotkeys section of the config: ids with strokes, or nested groups of them */
export interface HotkeyTree {
    [key: string]: Strokes | HotkeyTree | undefined
}

const BACKUP_KEY = 'sessionTools.hotkeyPresetBackup'

/** One line of the Xshell scheme */
export interface PresetRow {
    /** The Tabby hotkey */
    id: string
    /** What the keys do */
    action: string
    /** The keys Xshell uses */
    xshell: string
    /** The keys Tabby gets; defaults to the Xshell keys */
    strokes?: Strokes
    /** Keep Tabby's own default in addition to the Xshell keys */
    keepDefault?: boolean
    /** Tabby already uses these very keys for this: nothing to change */
    unchanged?: boolean
}

/** A line of the scheme with everything known that is needed to apply it */
export interface PlannedRow extends PresetRow {
    before: Strokes | undefined
    after: Strokes | undefined
    /** Other hotkeys that are bound to the same keys and have to give them up */
    conflicts: string[]
}

const KEYS = {
    altN: ['Alt-N'],
    altO: ['Alt-O'],
    altC: ['Alt-C'],
    closeTab: ['Ctrl-Shift-F4'],
    altRight: ['Alt-Right'],
    altLeft: ['Alt-Left'],
    reconnect: ['Ctrl-Shift-R'],
    duplicate: ['Alt-Shift-T'],
    newWindow: ['Ctrl-Alt-N'],
    copy: ['Ctrl-Insert'],
    clear: ['Ctrl-Shift-L'],
    fullScreen: ['Alt-Enter'],
    sftp: ['Ctrl-Alt-F'],
    composeBar: ['Alt-I'],
}

/** The keys Xshell 8 uses by default (per NetSarang's list), mapped onto Tabby */
export const XSHELL_PRESET: PresetRow[] = [
    { id: 'tab-1', action: _('Select session tab 1-9'), xshell: 'Alt-1 … Alt-9', unchanged: true },
    { id: 'paste', action: _('Paste'), xshell: 'Shift-Insert', unchanged: true },
    { id: 'next-tab', action: _('Next session tab'), xshell: 'Ctrl-Tab', unchanged: true },
    { id: 'previous-tab', action: _('Previous session tab'), xshell: 'Ctrl-Shift-Tab', unchanged: true },
    { id: 'new-tab', action: _('New session'), xshell: 'Alt-N', strokes: KEYS.altN, keepDefault: true },
    { id: 'profile-selector', action: _('Open session'), xshell: 'Alt-O', strokes: KEYS.altO, keepDefault: true },
    { id: 'disconnect-tab', action: _('Disconnect'), xshell: 'Alt-C', strokes: KEYS.altC },
    { id: 'close-tab', action: _('Close tab'), xshell: 'Ctrl-Shift-F4', strokes: KEYS.closeTab, keepDefault: true },
    { id: 'next-tab', action: _('Next session tab'), xshell: 'Alt-Right', strokes: KEYS.altRight, keepDefault: true },
    { id: 'previous-tab', action: _('Previous session tab'), xshell: 'Alt-Left', strokes: KEYS.altLeft, keepDefault: true },
    { id: 'reconnect-tab', action: _('Reconnect'), xshell: 'Ctrl-Shift-R', strokes: KEYS.reconnect },
    { id: 'duplicate-tab', action: _('Duplicate session'), xshell: 'Alt-Shift-T', strokes: KEYS.duplicate },
    { id: 'new-window', action: _('New window'), xshell: 'Ctrl-Alt-N', strokes: KEYS.newWindow, keepDefault: true },
    { id: 'copy', action: _('Copy'), xshell: 'Ctrl-Insert', strokes: KEYS.copy, keepDefault: true },
    { id: 'clear', action: _('Clear screen'), xshell: 'Ctrl-Shift-L', strokes: KEYS.clear },
    { id: 'toggle-fullscreen', action: _('Full screen'), xshell: 'Alt-Enter', strokes: KEYS.fullScreen, keepDefault: true },
    { id: 'open-sftp', action: _('New file transfer'), xshell: 'Ctrl-Alt-F', strokes: KEYS.sftp },
    { id: 'session-tools.focus-compose-bar', action: _('Move to the compose bar'), xshell: 'Alt-I', strokes: KEYS.composeBar },
]

const isStrokes = (value: Strokes | HotkeyTree | undefined): value is Strokes => typeof value === 'string' || Array.isArray(value)

/** A bound hotkey: alternatives, each one stroke or a sequence of strokes */
export interface BoundHotkey {
    id: string
    alternatives: string[][]
}

/** A hotkey as alternatives, each alternative being one stroke or a sequence of strokes */
export function sequences (strokes: Strokes): string[][] {
    const list: (string | string[])[] = typeof strokes === 'string' ? [strokes] : strokes
    return list.map(item => typeof item === 'string' ? [item] : item)
}

/** Reads a hotkey's strokes by its dotted id, as the hotkeys settings tab does */
export function readHotkey (hotkeys: HotkeyTree, id: string): Strokes | undefined {
    const parts = id.split('.')
    let branch: HotkeyTree | undefined = hotkeys
    for (const part of parts.slice(0, -1)) {
        const next: Strokes | HotkeyTree | undefined = branch?.[part]
        branch = isStrokes(next) ? undefined : next
    }
    const value = branch?.[parts[parts.length - 1]]
    return isStrokes(value) ? value : undefined
}

/** Stores a hotkey's strokes by its dotted id; undefined unbinds it */
export function writeHotkey (hotkeys: HotkeyTree, id: string, strokes: Strokes | undefined): void {
    const parts = id.split('.')
    let branch = hotkeys
    for (const part of parts.slice(0, -1)) {
        if (!branch[part]) {
            branch[part] = {}
        }
        branch = branch[part] as HotkeyTree
    }
    const leaf = parts[parts.length - 1]
    if (strokes === undefined) {
        Reflect.deleteProperty(branch, leaf)
    } else {
        branch[leaf] = strokes
    }
}

/** Every hotkey that is bound, by dotted id, mirroring how Tabby matches hotkeys */
export function boundHotkeys (hotkeys: HotkeyTree, prefix = ''): BoundHotkey[] {
    const result: BoundHotkey[] = []
    for (const key of Object.keys(hotkeys)) {
        const value = hotkeys[key]
        const id = prefix ? `${prefix}.${key}` : key
        if (isStrokes(value)) {
            const list = sequences(value)
            if (list.length) {
                result.push({ id, alternatives: list })
            }
        } else if (value instanceof Object) {
            result.push(...boundHotkeys(value, id))
        }
    }
    return result
}

/** A hotkey that has to give up its keys so the scheme can use them */
export interface DisplacedHotkey {
    id: string
    before: Strokes | undefined
}

/** What applying the scheme would change, and which other hotkeys it has to unbind */
export interface PresetPlan {
    rows: PlannedRow[]
    /** Other hotkeys that lose their keys because the scheme needs them */
    displaced: DisplacedHotkey[]
}

const sameSequence = (a: string[], b: string[]) => a.length === b.length && a.every((stroke, i) => stroke === b[i])

export function planPreset (config: ConfigService): PresetPlan {
    const hotkeys: HotkeyTree = config.store.hotkeys
    const touched = new Set(XSHELL_PRESET.filter(item => !item.unchanged).map(item => item.id))
    const bound = boundHotkeys(hotkeys)
    const rows = XSHELL_PRESET.map((item): PlannedRow => {
        const before = readHotkey(hotkeys, item.id)
        if (item.unchanged === true || item.strokes === undefined) {
            return { ...item, before, after: before, conflicts: [] }
        }
        const wanted = sequences(item.strokes)
        const after = item.keepDefault && before !== undefined ? [...sequences(before), ...wanted] : item.strokes
        const conflicts = bound
            .filter(other => !touched.has(other.id) && other.alternatives.some(alt => wanted.some(want => sameSequence(alt, want))))
            .map(other => other.id)
        return { ...item, before, after, conflicts }
    })
    const displacedIds = new Set(rows.flatMap(planned => planned.conflicts))
    return {
        rows,
        displaced: [...displacedIds].map(id => ({ id, before: readHotkey(hotkeys, id) })),
    }
}

/** Whether a previously applied scheme can be undone */
export function hasPresetBackup (): boolean {
    return !!window.localStorage.getItem(BACKUP_KEY)
}

/** Applies the scheme: the listed hotkeys get the Xshell keys, clashing ones are unbound. Keeps what is needed to undo it. */
export function applyPreset (config: ConfigService, plan: PresetPlan): void {
    const backup: Record<string, Strokes | null> = {}
    const hotkeys = config.store.hotkeys
    for (const row of plan.rows) {
        if (row.unchanged) {
            continue
        }
        backup[row.id] = row.before ?? null
        writeHotkey(hotkeys, row.id, row.after)
    }
    for (const displaced of plan.displaced) {
        backup[displaced.id] = displaced.before ?? null
        writeHotkey(hotkeys, displaced.id, undefined)
    }
    window.localStorage.setItem(BACKUP_KEY, JSON.stringify(backup))
}

/** Restores the hotkeys as they were before the scheme was applied; returns how many were touched */
export function undoPreset (config: ConfigService): number {
    const raw = window.localStorage.getItem(BACKUP_KEY)
    if (!raw) {
        return 0
    }
    let backup: Record<string, Strokes | null> = {}
    try {
        backup = JSON.parse(raw)
    } catch {
        return 0
    }
    const hotkeys = config.store.hotkeys
    let restored = 0
    for (const [id, strokes] of Object.entries(backup)) {
        writeHotkey(hotkeys, id, strokes ?? undefined)
        restored++
    }
    window.localStorage.removeItem(BACKUP_KEY)
    return restored
}

/** The name Tabby shows for a hotkey, e.g. in its settings */
export function hotkeyName (hotkeys: HotkeysService, id: string): string {
    // typed as always present, but unknown for an id no provider describes
    const findDescription = (key: string): HotkeyDescription | undefined => hotkeys.getHotkeyDescription(key)
    return findDescription(id)?.name ?? id
}
