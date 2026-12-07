import type { ComposeSendScope, QuickCommand } from '../api'
import { composeDelays } from '../compose/composeSend'

/** Default pause between lines when a multi-line quick command is sent line by line */
export const DEFAULT_QUICK_LINE_DELAY_MS = 200

const VALID_SCOPES: readonly ComposeSendScope[] = ['pane', 'broadcast', 'all']

/** Whether a command contains more than one line */
export function isMultiLineCommand (text: string): boolean {
    return /\r|\n/.test(text)
}

/**
 * What a session receives for a quick command:
 * - Single line: the text, ended with `\r` when `addNewLine` is true.
 * - Multi-line as a whole (`lineByLine` false): lines joined with `\r`, ended with `\r` when `addNewLine` is true.
 * - Multi-line line by line (`lineByLine` true): one write per non-empty line; every line before the last ends
 *   with `\r`, and the last ends with `\r` when `addNewLine` is true.
 */
export function quickCommandPayloads (text: string, addNewLine: boolean, lineByLine: boolean): string[] {
    const normalized = text.replace(/\r\n?/g, '\n')
    const lines = normalized.split('\n')
    const tail = addNewLine ? '\r' : ''
    if (!lineByLine || lines.length === 1) {
        return [lines.join('\r') + tail]
    }
    const nonEmpty = lines.filter(line => line.trim())
    if (!nonEmpty.length) {
        return []
    }
    return nonEmpty.map((line, index) => line + (index < nonEmpty.length - 1 ? '\r' : tail))
}

/** The pauses as a quick command keeps them: whole milliseconds; undefined unless every one is a number, none below 0 */
export function normalizedPauses (pauses: unknown): number[] | undefined {
    if (!Array.isArray(pauses) || !pauses.every(pause => typeof pause === 'number' && Number.isFinite(pause) && pause >= 0)) {
        return undefined
    }
    return (pauses as number[]).map(pause => Math.round(pause))
}

/**
 * How long to wait before each payload when sending a quick command, in milliseconds. Sent line by
 * line with the pauses as recorded, one after each line but the last, each line waits for the one
 * that followed the line before it; otherwise for the same delay after every line.
 */
export function quickCommandDelays (payloads: string[], lineByLine: boolean, lineDelayMs?: number, pauses?: number[]): number[] {
    const recorded = lineByLine ? normalizedPauses(pauses) : undefined
    if (recorded && recorded.length === payloads.length - 1) {
        let at = 0
        return payloads.map((_, index) => index === 0 ? 0 : (at += recorded[index - 1]))
    }
    const delay = typeof lineDelayMs === 'number' && Number.isFinite(lineDelayMs) && lineDelayMs >= 0
        ? lineDelayMs
        : DEFAULT_QUICK_LINE_DELAY_MS
    return composeDelays(payloads, lineByLine, delay)
}

/** Whether a quick command, sent line by line, waits the pauses as recorded: it has one fewer line than pauses */
export function pausesFit (command: Pick<QuickCommand, 'command' | 'lineByLine' | 'linePauses'>): boolean {
    if (!command.lineByLine || !command.linePauses?.length) {
        return false
    }
    const lines = command.command.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim()).length
    return command.linePauses.length === lines - 1
}

/** A single-line summary of a (possibly multi-line) command for menus and lists */
export function quickCommandPreview (text: string, maxLength = 80): string {
    const collapsed = text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join(' ↵ ')
    if (collapsed.length <= maxLength) {
        return collapsed
    }
    return maxLength > 1 ? collapsed.slice(0, maxLength - 1) + '…' : collapsed.slice(0, maxLength)
}

/** A short default name suggested when saving a command text as a quick command */
export function suggestedQuickCommandName (text: string, maxLength = 32): string {
    const firstLine = text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .find(Boolean) ?? ''
    if (firstLine.length <= maxLength) {
        return firstLine
    }
    return maxLength > 1 ? firstLine.slice(0, maxLength - 1) + '…' : firstLine.slice(0, maxLength)
}

/** Trims leading and trailing blank lines from captured text while preserving internal newlines and indentation */
export function cleanCapturedCommand (text: string): string {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    let start = 0
    while (start < lines.length && !lines[start].trim()) {
        start++
    }
    let end = lines.length - 1
    while (end >= start && !lines[end].trim()) {
        end--
    }
    if (start > end) {
        return ''
    }
    const kept = lines.slice(start, end + 1)
    if (kept.length === 1) {
        return kept[0].trim()
    }
    return kept.join('\n')
}

/** Distinct non-empty group names of a quick command list, in order of appearance */
export function quickCommandGroups (commands: readonly Pick<QuickCommand, 'group'>[]): string[] {
    const seen = new Set<string>()
    for (const command of commands) {
        const group = command.group?.trim()
        if (group) {
            seen.add(group)
        }
    }
    return [...seen]
}

/** Filters quick commands for the quick command bar: `''` returns all; `'__ungrouped__'` only ungrouped; otherwise that group */
export const UNGROUPED_FILTER = '__ungrouped__'

export function filterQuickCommandsByGroup<T extends Pick<QuickCommand, 'group'>> (commands: readonly T[], selectedGroup: string): T[] {
    if (!selectedGroup) {
        return [...commands]
    }
    if (selectedGroup === UNGROUPED_FILTER) {
        return commands.filter(command => !command.group?.trim())
    }
    return commands.filter(command => command.group?.trim() === selectedGroup)
}

/** Validates and normalizes an imported quick command entry; returns null when unusable */
export function normalizeQuickCommand (raw: unknown): QuickCommand | null {
    if (!raw || typeof raw !== 'object') {
        return null
    }
    const item = raw as Record<string, unknown>
    if (typeof item.command !== 'string' || !item.command) {
        return null
    }
    const command: QuickCommand = {
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : suggestedQuickCommandName(item.command) || item.command,
        command: item.command,
        addNewLine: item.addNewLine !== false,
    }
    if (typeof item.group === 'string' && item.group.trim()) {
        command.group = item.group.trim()
    }
    if (item.lineByLine === true) {
        command.lineByLine = true
    }
    if (typeof item.lineDelayMs === 'number' && Number.isFinite(item.lineDelayMs) && item.lineDelayMs >= 0) {
        command.lineDelayMs = Math.round(item.lineDelayMs)
    }
    const pauses = normalizedPauses(item.linePauses)
    if (pauses?.length) {
        command.linePauses = pauses
    }
    if (typeof item.scope === 'string' && (VALID_SCOPES as readonly string[]).includes(item.scope)) {
        const scope = item.scope as ComposeSendScope
        if (scope !== 'pane') {
            command.scope = scope
        }
    }
    return command
}
