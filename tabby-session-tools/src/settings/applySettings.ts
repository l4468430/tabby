/** Whether a value is a plain object, as opposed to an array, a proxy or something else */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { __setValue?: unknown }).__setValue !== 'function'

/**
 * Copies the settings in `source` onto `target`, which is a Tabby config proxy: leaves are
 * assigned one by one (assigning a whole section to a proxy is ignored), objects are walked,
 * arrays go over as they are. Keys of the proxy itself and keys not in the target are skipped,
 * so an imported file from another version cannot invent settings.
 */
export function applySettings (target: Record<string, unknown>, source: Record<string, unknown>): number {
    let changed = 0
    for (const [key, value] of Object.entries(source)) {
        if (key.startsWith('__') || !(key in target)) {
            continue
        }
        const current = target[key]
        if (isPlainObject(value) && current && typeof current === 'object') {
            changed += applySettings(current as Record<string, unknown>, value)
            continue
        }
        if (JSON.stringify(current) !== JSON.stringify(value)) {
            target[key] = value
            changed++
        }
    }
    return changed
}
