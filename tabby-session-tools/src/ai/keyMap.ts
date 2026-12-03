const NAMED_KEYS: Record<string, string> = {
    'ctrl-c': '\x03',
    'ctrl-d': '\x04',
    'ctrl-z': '\x1a',
    'ctrl-l': '\x0c',
    'ctrl-a': '\x01',
    'ctrl-e': '\x05',
    'ctrl-u': '\x15',
    'ctrl-k': '\x0b',
    'ctrl-w': '\x17',
    'ctrl-r': '\x12',
    enter: '\r',
    'return': '\r',
    tab: '\t',
    esc: '\x1b',
    escape: '\x1b',
    backspace: '\x7f',
    space: ' ',
    up: '\x1b[A',
    down: '\x1b[B',
    right: '\x1b[C',
    left: '\x1b[D',
    home: '\x1b[H',
    end: '\x1b[F',
    pageup: '\x1b[5~',
    pagedown: '\x1b[6~',
    'delete': '\x1b[3~',
}

/** Resolves a named key (e.g. `ctrl-c`, `enter`, `up`) or single printable ASCII char into terminal bytes */
export function resolveKeySequence (key: string): string | null {
    const trimmed = key.trim()
    if (!trimmed) {
        return null
    }
    const lower = trimmed.toLowerCase()
    if (lower in NAMED_KEYS) {
        return NAMED_KEYS[lower]
    }
    if (trimmed.length === 1 && trimmed.charCodeAt(0) >= 0x20 && trimmed.charCodeAt(0) <= 0x7e) {
        return trimmed
    }
    return null
}

/** List of supported named keys for MCP tool schema documentation */
export const SUPPORTED_KEY_NAMES = Object.keys(NAMED_KEYS)
