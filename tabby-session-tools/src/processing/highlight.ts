import type { HighlightRule } from '../api'

import { SgrTracker } from './sgrState'

const SGR_PATTERN = /\x1b\[[0-9;]*m/g

/** A few color names, as indices of the xterm 256-color palette */
const NAMED_COLORS: Record<string, number> = {
    black: 0,
    red: 1,
    green: 2,
    yellow: 3,
    blue: 4,
    magenta: 5,
    cyan: 6,
    white: 7,
    gray: 8,
    grey: 8,
    brown: 130,
    purple: 135,
    orange: 208,
    pink: 207,
}

/**
 * Converts a CSS-like color into the parameter part of an SGR sequence:
 * `#rgb`, `#rrggbb`, `rgb(r,g,b)`, a palette index (`0`-`255`) or one of a few names.
 * Returns null for colors the terminal should leave as it is.
 */
export function colorToSGR (color: string, foreground: boolean): string | null {
    const value = color.trim().toLowerCase()
    if (!value || value === 'default' || value === 'none' || value === 'null') {
        return null
    }
    const base = foreground ? '38' : '48'
    let match = /^#([0-9a-f]{3})$/.exec(value)
    if (match) {
        const [r, g, b] = [...match[1]].map(x => parseInt(x + x, 16))
        return `${base};2;${r};${g};${b}`
    }
    match = /^#([0-9a-f]{6})$/.exec(value)
    if (match) {
        const n = parseInt(match[1], 16)
        return `${base};2;${n >> 16};${(n >> 8) & 255};${n & 255}`
    }
    match = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(value)
    if (match) {
        return `${base};2;${match[1]};${match[2]};${match[3]}`
    }
    match = /^(\d{1,3})$/.exec(value)
    if (match && Number(match[1]) <= 255) {
        return `${base};5;${Number(match[1])}`
    }
    if (value in NAMED_COLORS) {
        return `${base};5;${NAMED_COLORS[value]}`
    }
    return null
}

export interface TextMatch {
    start: number
    end: number
}

export interface CompiledRule {
    /** SGR sequence that paints a match */
    sgr: string
    /** All matches in a piece of plain text, in UTF-16 code unit offsets */
    find: (text: string) => TextMatch[]
}

function findAll (pattern: RegExp, text: string): TextMatch[] {
    const matches: TextMatch[] = []
    pattern.lastIndex = 0
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match[0].length === 0) {
            pattern.lastIndex++
            continue
        }
        matches.push({ start: match.index, end: match.index + match[0].length })
    }
    return matches
}

function findLiteral (needle: string, text: string, caseSensitive: boolean): TextMatch[] {
    const haystack = caseSensitive ? text : text.toLowerCase()
    const search = caseSensitive ? needle : needle.toLowerCase()
    const matches: TextMatch[] = []
    let index = 0
    while (search.length) {
        const found = haystack.indexOf(search, index)
        if (found < 0) {
            break
        }
        matches.push({ start: found, end: found + search.length })
        index = found + search.length
    }
    return matches
}

/** Compiles a regular expression, or returns null if it does not parse */
function tryRegExp (source: string, flags: string): RegExp|null {
    try {
        return new RegExp(source, flags)
    } catch {
        return null
    }
}

/** Turns a rule into something fast to apply; rules that would change nothing or do not parse yield null */
export function compileHighlightRule (rule: HighlightRule): CompiledRule|null {
    const params: string[] = []
    if (rule.bold) {
        params.push('1')
    }
    const foreground = rule.foreground ? colorToSGR(rule.foreground, true) : null
    if (foreground) {
        params.push(foreground)
    }
    const background = rule.background ? colorToSGR(rule.background, false) : null
    if (background) {
        params.push(background)
    }
    if (!params.length || !rule.pattern) {
        return null
    }
    const sgr = `\x1b[${params.join(';')}m`
    if (rule.wholeWord) {
        // a keyword must stand alone: letters, digits, underscores and CJK characters next to it rule a match out
        const source = rule.isRegex ? rule.pattern : rule.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const pattern = tryRegExp(`(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`, rule.caseSensitive ? 'gu' : 'giu')
        return pattern ? { sgr, find: text => findAll(pattern, text) } : null
    }
    if (!rule.isRegex) {
        return { sgr, find: text => findLiteral(rule.pattern, text, rule.caseSensitive) }
    }
    const pattern = tryRegExp(rule.pattern, rule.caseSensitive ? 'gu' : 'giu')
    if (!pattern) {
        return null
    }
    return { sgr, find: text => findAll(pattern, text) }
}

/** Groups rules by their group for the settings, in order of first appearance */
export function groupHighlightRules<T extends { group?: string }> (rules: T[]): { group: string; rules: T[] }[] {
    const groups: { group: string; rules: T[] }[] = []
    for (const rule of rules) {
        const group = rule.group?.trim() ?? ''
        let found = groups.find(item => item.group === group)
        if (!found) {
            found = { group, rules: [] }
            groups.push(found)
        }
        found.rules.push(rule)
    }
    return groups
}

/** Compiles the enabled rules, ignoring the ones that cannot be applied */
export function compileHighlightRules (rules: HighlightRule[]): CompiledRule[] {
    return rules.filter(rule => rule.enabled).map(compileHighlightRule).filter((rule): rule is CompiledRule => rule !== null)
}

interface Token {
    sgr?: string
    text?: string
}

function tokenize (line: string): Token[] {
    const tokens: Token[] = []
    let last = 0
    SGR_PATTERN.lastIndex = 0
    for (let match = SGR_PATTERN.exec(line); match !== null; match = SGR_PATTERN.exec(line)) {
        if (match.index > last) {
            tokens.push({ text: line.slice(last, match.index) })
        }
        tokens.push({ sgr: match[0] })
        last = match.index + match[0].length
    }
    if (last < line.length) {
        tokens.push({ text: line.slice(last) })
    }
    return tokens
}

/**
 * Paints every match of the rules in a line of terminal output.
 *
 * The line may contain SGR sequences; they are kept, and whatever attributes were in effect are
 * restored after each highlighted match.
 */
export function highlightLine (line: string, rules: CompiledRule[]): string {
    if (!rules.length || !line) {
        return line
    }
    const tokens = tokenize(line)
    let visible = ''
    for (const token of tokens) {
        if (token.text) {
            visible += token.text
        }
    }
    if (!visible) {
        return line
    }

    // collect the matches, then drop the ones overlapping an earlier (or longer) one
    const matches: (TextMatch & { sgr: string })[] = []
    for (const rule of rules) {
        for (const match of rule.find(visible)) {
            matches.push({ ...match, sgr: rule.sgr })
        }
    }
    if (!matches.length) {
        return line
    }
    matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
    const chosen: typeof matches = []
    let lastEnd = 0
    for (const match of matches) {
        if (match.start >= lastEnd) {
            chosen.push(match)
            lastEnd = match.end
        }
    }

    const tracker = new SgrTracker()
    let out = ''
    let offset = 0
    for (const token of tokens) {
        if (token.sgr !== undefined) {
            tracker.push(token.sgr)
            out += token.sgr
            continue
        }
        const text = token.text!
        const start = offset
        const end = offset + text.length
        let position = start
        for (const match of chosen) {
            if (match.end <= start) {
                continue
            }
            if (match.start >= end) {
                break
            }
            const from = Math.max(match.start, start)
            const to = Math.min(match.end, end)
            if (from > position) {
                out += text.slice(position - start, from - start)
            }
            out += '\x1b[0m' + match.sgr + text.slice(from - start, to - start) + tracker.restore()
            position = to
        }
        if (position < end) {
            out += text.slice(position - start)
        }
        offset = end
    }
    return out
}
