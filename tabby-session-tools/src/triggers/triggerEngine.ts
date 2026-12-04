import type { TriggerRule } from '../api'
import { AnsiStripper } from '../logging/ansiStripper'

/** Maximum plain-text tail kept for cross-chunk trigger matching */
const MAX_TAIL_CHARS = 4096
/** Default cooldown between consecutive fires of a rule */
export const DEFAULT_TRIGGER_COOLDOWN_MS = 1000

export interface TriggerHit {
    rule: TriggerRule
    match: string
    /** Decoded text to send (for `action === 'send'`) or notification message (for `action === 'notify'`) */
    payload: string
}

interface CompiledRule {
    rule: TriggerRule
    /** What the rule was when it was compiled. A rule is not replaced when it is edited: the one object is changed in place, so what it is now cannot tell whether it was changed */
    key: string
    regex: RegExp | null
    needle: string
    consumed: number
    lastFiredAt: number
    firedCount: number
}

/** Decodes `\r`, `\n`, `\t`, `\\` escapes in a trigger response and appends `\r` when asked */
export function decodeTriggerResponse (text: string, addNewLine: boolean): string {
    const decoded = text.replace(/\\([rnt\\])/g, (_whole, ch: string) => {
        switch (ch) {
            case 'r': return '\r'
            case 'n': return '\n'
            case 't': return '\t'
            default: return '\\'
        }
    })
    return addNewLine ? decoded + '\r' : decoded
}

/** Validates and normalizes an imported trigger rule; returns null when unusable */
export function normalizeTriggerRule (raw: unknown): TriggerRule | null {
    if (!raw || typeof raw !== 'object') {
        return null
    }
    const item = raw as Record<string, unknown>
    if (typeof item.pattern !== 'string' || !item.pattern) {
        return null
    }
    const action = item.action === 'notify' ? 'notify' : 'send'
    const cooldownMs = typeof item.cooldownMs === 'number' && Number.isFinite(item.cooldownMs) && item.cooldownMs >= 0
        ? Math.round(item.cooldownMs)
        : DEFAULT_TRIGGER_COOLDOWN_MS
    return {
        enabled: item.enabled !== false,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.pattern,
        pattern: item.pattern,
        isRegex: !!item.isRegex,
        caseSensitive: !!item.caseSensitive,
        action,
        response: typeof item.response === 'string' ? item.response : '',
        addNewLine: item.addNewLine !== false,
        cooldownMs,
        once: !!item.once,
    }
}

/** Whether a rule is on. One that says nothing about it is on, as one written by hand in the settings file may leave it out */
export function triggerRuleEnabled (rule: Pick<TriggerRule, 'enabled'>): boolean {
    return rule.enabled ?? true
}

/** Whether a rule is to be watched for: it is switched on and has something to look for */
export function triggerRuleActive (rule: Pick<TriggerRule, 'enabled' | 'pattern'>): boolean {
    return triggerRuleEnabled(rule) && !!rule.pattern
}

/** What tells a rule apart from the others of a list: everything about it that matters */
function ruleKey (rule: TriggerRule): string {
    return JSON.stringify([
        rule.name,
        rule.pattern,
        !!rule.isRegex,
        !!rule.caseSensitive,
        rule.action,
        rule.response,
        rule.addNewLine,
        rule.cooldownMs,
        !!rule.once,
    ])
}

function compileRule (rule: TriggerRule, initialConsumed: number): CompiledRule | null {
    if (!triggerRuleActive(rule)) {
        return null
    }
    let regex: RegExp | null = null
    if (rule.isRegex) {
        try {
            regex = new RegExp(rule.pattern, rule.caseSensitive ? 'u' : 'iu')
        } catch {
            // invalid regex is skipped silently so editing a pattern mid-flight never throws
            return null
        }
    }
    return {
        rule,
        key: ruleKey(rule),
        regex,
        needle: rule.caseSensitive ? rule.pattern : rule.pattern.toLowerCase(),
        consumed: initialConsumed,
        lastFiredAt: -Infinity,
        firedCount: 0,
    }
}

/**
 * Passively watches a terminal's output stream, strips ANSI escape codes, and matches enabled
 * trigger rules against a rolling tail buffer (including prompts without a trailing newline).
 *
 * Each rule tracks its own stream cursor (`consumed`) so the same bytes never re-trigger, plus
 * a per-rule cooldown and optional one-shot (`once`) limit.
 */
export class TriggerEngine {
    private stripper = new AnsiStripper()
    private tail = ''
    private totalChars = 0
    private compiled: CompiledRule[] = []

    constructor (rules: readonly TriggerRule[] = []) {
        this.setRules(rules)
    }

    /**
     * The rules are handed over again whenever the settings are saved, for whatever reason. A rule
     * that is as it was goes on as it was, keeping how far it has matched and how often it has
     * fired: otherwise a rule that fires once would fire again on every save. A rule that is new,
     * or changed, starts from where the stream stands, so that it does not fire on output that
     * went by before it was there.
     */
    setRules (rules: readonly TriggerRule[]): void {
        const kept = new Map(this.compiled.map(entry => [entry.key, entry]))
        const next: CompiledRule[] = []
        for (const rule of rules) {
            // switched off, or with nothing to look for: it is not watched for, whatever it was
            if (!triggerRuleActive(rule)) {
                continue
            }
            const key = ruleKey(rule)
            const previous = kept.get(key)
            if (previous) {
                // listed twice: the second one is a rule of its own
                kept.delete(key)
                next.push(previous)
                continue
            }
            const entry = compileRule(rule, this.totalChars)
            if (entry) {
                next.push(entry)
            }
        }
        this.compiled = next
    }

    /** Clears buffered output and resets per-connection `once` / cooldown counters (e.g. on reconnect) */
    reset (): void {
        this.stripper = new AnsiStripper()
        this.tail = ''
        this.totalChars = 0
        for (const entry of this.compiled) {
            entry.consumed = 0
            entry.lastFiredAt = -Infinity
            entry.firedCount = 0
        }
    }

    feed (data: Buffer | string, now = Date.now()): TriggerHit[] {
        if (!this.compiled.length) {
            return []
        }
        const plain = this.stripper.push(data)
        if (!plain) {
            return []
        }
        this.tail += plain
        this.totalChars += plain.length
        if (this.tail.length > MAX_TAIL_CHARS) {
            this.tail = this.tail.slice(this.tail.length - MAX_TAIL_CHARS)
        }
        const bufferStart = this.totalChars - this.tail.length
        const hits: TriggerHit[] = []

        for (const entry of this.compiled) {
            if (entry.rule.once && entry.firedCount > 0) {
                continue
            }
            const scanFrom = Math.max(0, entry.consumed - bufferStart)
            if (scanFrom >= this.tail.length) {
                continue
            }
            const windowText = this.tail.slice(scanFrom)
            let matchedText: string | null = null
            let matchEndRel = -1

            if (entry.regex) {
                const match = entry.regex.exec(windowText)
                if (match && match[0].length > 0) {
                    matchedText = match[0]
                    matchEndRel = match.index + match[0].length
                }
            } else {
                const haystack = entry.rule.caseSensitive ? windowText : windowText.toLowerCase()
                const idx = haystack.indexOf(entry.needle)
                if (idx !== -1) {
                    matchedText = windowText.slice(idx, idx + entry.rule.pattern.length)
                    matchEndRel = idx + entry.rule.pattern.length
                }
            }

            if (matchedText === null) {
                continue
            }
            // Advance past the match regardless of cooldown so the same text never re-triggers
            // once the cooldown expires.
            entry.consumed = bufferStart + scanFrom + matchEndRel
            if (entry.rule.cooldownMs > 0 && now - entry.lastFiredAt < entry.rule.cooldownMs) {
                continue
            }
            entry.lastFiredAt = now
            entry.firedCount++
            const payload = entry.rule.action === 'send'
                ? decodeTriggerResponse(entry.rule.response, entry.rule.addNewLine)
                : (entry.rule.response.trim() || `${entry.rule.name}: ${matchedText}`)
            hits.push({ rule: entry.rule, match: matchedText, payload })
        }

        return hits
    }
}
