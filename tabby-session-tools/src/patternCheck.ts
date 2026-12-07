// What is the matter with a rule's pattern, for where the rule is written. An expression that does
// not parse is skipped by the engines without a word, the highlighter's and the triggers', and the
// rule only seems not to work.

/** What is the matter with a pattern */
export type PatternProblem =
    /** The expression does not parse; `reason` is the engine's own word for why */
    | { kind: 'invalid', reason: string }
    /** Written `/expression/flags`, as JavaScript and many tools have it: here that is matched as typed */
    | { kind: 'slashes' }

/** What a rule says of its pattern */
export interface PatternOptions {
    isRegex?: boolean
    caseSensitive?: boolean
    /** A keyword has to stand alone: the highlighter wraps the expression for that */
    wholeWord?: boolean
}

// as the highlighter wraps a whole-word expression
const WHOLE_WORD_BEFORE = '(?<![\\p{L}\\p{N}_])(?:'
const WHOLE_WORD_AFTER = ')(?![\\p{L}\\p{N}_])'

/** Tells why an expression does not parse, in the form the engines give it; null where it does */
function parseProblem (source: string, flags: string): string | null {
    try {
        new RegExp(source, flags)
        return null
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
}

/** What is the matter with a pattern as a rule gives it, or null when nothing is */
export function patternProblem (pattern: string, options: PatternOptions): PatternProblem | null {
    if (!options.isRegex || !pattern) {
        return null
    }
    // the flags the engines give the expression
    const flags = options.caseSensitive ? 'u' : 'iu'
    const invalid = parseProblem(options.wholeWord ? WHOLE_WORD_BEFORE + pattern + WHOLE_WORD_AFTER : pattern, flags)
    if (invalid !== null) {
        return { kind: 'invalid', reason: invalid }
    }
    // the letters after the closing slash are flags as JavaScript spells them, so this is not a path
    const written = /^\/(.+)\/([dgimsuvy]+)$/.exec(pattern)
    if (written) {
        return { kind: 'slashes' }
    }
    return null
}
