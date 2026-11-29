/** A `${name}` or `${name:default}` placeholder in a quick command */
export interface Placeholder {
    name: string
    /** The text after the colon, to offer as the initial value; null when there is none */
    fallback: string | null
}

const PLACEHOLDER = /\$\{([^{}:]+?)(?::([^{}]*))?\}/gu

/** The placeholders of a text in order of appearance, each name once */
export function findPlaceholders (text: string): Placeholder[] {
    const seen = new Map<string, Placeholder>()
    PLACEHOLDER.lastIndex = 0
    for (let match = PLACEHOLDER.exec(text); match !== null; match = PLACEHOLDER.exec(text)) {
        const name = (match[1] as string).trim()
        const fallback = match[2] as string | undefined
        if (name && !seen.has(name)) {
            seen.set(name, { name, fallback: fallback ?? null })
        }
    }
    return [...seen.values()]
}

/** Replaces the placeholders with their values; ones without a value stay as they are */
export function fillPlaceholders (text: string, values: Record<string, string>): string {
    return text.replace(PLACEHOLDER, (whole, name: string) => {
        const key = name.trim()
        return values[key] ?? whole
    })
}

/** Quick commands grouped by their group, in order of first appearance; commands without a group come first */
export function groupQuickCommands<T extends { group?: string }> (commands: T[]): { group: string; commands: T[] }[] {
    const groups: { group: string; commands: T[] }[] = []
    const bucket = (group: string) => {
        let found = groups.find(item => item.group === group)
        if (!found) {
            found = { group, commands: [] }
            groups.push(found)
        }
        return found
    }
    for (const command of commands) {
        if (!command.group?.trim()) {
            bucket('').commands.push(command)
        }
    }
    for (const command of commands) {
        if (command.group?.trim()) {
            bucket(command.group.trim()).commands.push(command)
        }
    }
    return groups
}
