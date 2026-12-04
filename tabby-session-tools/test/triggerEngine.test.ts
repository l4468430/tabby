import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { TriggerRule } from '../src/api'
import { decodeTriggerResponse, normalizeTriggerRule, TriggerEngine, triggerRuleActive, triggerRuleEnabled } from '../src/triggers/triggerEngine'

function rule (overrides: Partial<TriggerRule> = {}): TriggerRule {
    return {
        enabled: true,
        name: 'Auto login',
        pattern: 'login:',
        isRegex: false,
        caseSensitive: false,
        action: 'send',
        response: 'root',
        addNewLine: true,
        cooldownMs: 1000,
        once: false,
        ...overrides,
    }
}

test('matches prompts without a trailing newline even when split across chunks and wrapped in ANSI color', () => {
    const engine = new TriggerEngine([rule()])
    assert.deepEqual(engine.feed(Buffer.from('\x1b[32mlog'), 1000), [])
    const hits = engine.feed(Buffer.from('in:\x1b[0m '), 1050)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].match, 'login:')
    assert.equal(hits[0].payload, 'root\r')
    // subsequent unrelated output does not re-trigger on the old match
    assert.deepEqual(engine.feed('Password: ', 5000), [])
})

test('supports regex, case sensitivity, escaped response sequences, and notify action', () => {
    const engine = new TriggerEngine([
        rule({ name: 'U-Boot', pattern: 'Hit any key.*autoboot', isRegex: true, response: '\\t\\n', addNewLine: false }),
        rule({ name: 'Panic', pattern: 'KERNEL PANIC', caseSensitive: true, action: 'notify', response: 'Board crashed!' }),
    ])
    assert.deepEqual(engine.feed('kernel panic\n', 1000), [])
    const hits = engine.feed('Hit any key to stop autoboot: 3\nKERNEL PANIC!\n', 2000)
    assert.equal(hits.length, 2)
    assert.equal(hits[0].payload, '\t\n')
    assert.equal(hits[1].payload, 'Board crashed!')
    assert.equal(decodeTriggerResponse('a\\rb\\nc\\\\d', false), 'a\rb\nc\\d')
})

test('enforces cooldown to prevent echo loops and enforces once until reset', () => {
    const engine = new TriggerEngine([
        rule({ pattern: 'PING', cooldownMs: 1000, once: false }),
        rule({ name: 'First only', pattern: 'BOOT', cooldownMs: 0, once: true, response: 'go' }),
    ])
    assert.equal(engine.feed('PING', 1000).length, 1)
    // within cooldown: suppressed AND cursor still advances past it
    assert.equal(engine.feed('PING', 1500).length, 0)
    // after cooldown without a new PING: still 0
    assert.equal(engine.feed('ok', 2500).length, 0)
    // new PING after cooldown fires again
    assert.equal(engine.feed('PING', 2500).length, 1)

    // once rule fires only once until reset()
    assert.equal(engine.feed('BOOT', 3000).length, 1)
    assert.equal(engine.feed('BOOT', 5000).length, 0)
    engine.reset()
    assert.equal(engine.feed('BOOT', 6000).length, 1)
})

test('invalid regex and disabled rules are ignored cleanly', () => {
    const engine = new TriggerEngine([
        rule({ pattern: '[unclosed', isRegex: true }),
        rule({ enabled: false, pattern: 'hello' }),
    ])
    assert.deepEqual(engine.feed('hello [unclosed', 1000), [])
})

test('a rule that says nothing about being on is on, as one written by hand may not', () => {
    // as it comes from the settings file: no "enabled" in it at all
    const handWritten: TriggerRule = { name: 'Login', pattern: 'login:', response: 'root' } as TriggerRule
    assert.equal(triggerRuleEnabled(handWritten), true)
    assert.equal(triggerRuleEnabled({ ...handWritten, enabled: false }), false)
    assert.equal(triggerRuleActive({ ...handWritten, pattern: '' }), false)
    const engine = new TriggerEngine([handWritten])
    assert.equal(engine.feed('login:', 1000).length, 1)
})

test('a rule handed over unchanged goes on as it was, so saving the settings does not let a once-rule fire twice', () => {
    const rules = [
        rule({ name: 'First only', pattern: 'BOOT', cooldownMs: 0, once: true, response: 'go' }),
        rule({ pattern: 'PING', cooldownMs: 10_000 }),
    ]
    const engine = new TriggerEngine(rules)
    assert.equal(engine.feed('BOOT PING', 1000).length, 2)
    // the settings are saved for some other reason: the same rules come round again, as new objects
    engine.setRules(rules.map(item => ({ ...item })))
    assert.equal(engine.feed('BOOT', 2000).length, 0, 'a rule that fires once stays done')
    assert.equal(engine.feed('PING', 3000).length, 0, 'the cooldown is not started over')
    assert.equal(engine.feed('PING', 12000).length, 1)
    // a reconnect is where everything starts over
    engine.reset()
    assert.equal(engine.feed('BOOT', 13000).length, 1)
})

test('a rule that was changed, or added, starts from where the stream stands and does not fire on what went by before', () => {
    const engine = new TriggerEngine([rule({ pattern: 'login:', once: true })])
    assert.equal(engine.feed('login:', 1000).length, 1)
    // "Password:" came and went while the rule still looked for something else
    assert.deepEqual(engine.feed('Password: asked for earlier', 1500), [])
    // the pattern is edited: as a rule it is a new one, and what went by before stays gone
    engine.setRules([rule({ pattern: 'Password:', once: true })])
    assert.deepEqual(engine.feed('nothing of interest', 2000), [])
    assert.equal(engine.feed('Password:', 2000).length, 1)
    // the same pattern with another response is another rule too
    engine.setRules([rule({ pattern: 'Password:', once: true, response: 'letmein' })])
    const hits = engine.feed('Password:', 3000)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].payload, 'letmein\r')
    // a rule added while output is flowing does not fire on the output before it
    assert.deepEqual(engine.feed('some old text', 3500), [])
    engine.setRules([rule({ pattern: 'Password:', once: true, response: 'letmein' }), rule({ pattern: 'old text' })])
    assert.deepEqual(engine.feed('more text', 4000), [])
    assert.equal(engine.feed('old text', 4000).length, 1)
})

test('a rule that is taken out and put back is a new one, as it was not there to see what went by', () => {
    const once = rule({ pattern: 'BOOT', cooldownMs: 0, once: true })
    const engine = new TriggerEngine([once])
    assert.equal(engine.feed('BOOT', 1000).length, 1)
    engine.setRules([])
    engine.setRules([once])
    assert.equal(engine.feed('BOOT', 2000).length, 1)
})

test('a rule that was edited in place is told from how it was, as the settings change the one object', () => {
    // the settings hold one object per rule and change its fields; the same object comes round again
    const edited = rule({ pattern: 'BOOT', cooldownMs: 0, once: true, response: 'go' })
    const engine = new TriggerEngine([edited])
    assert.equal(engine.feed('BOOT', 1000).length, 1)
    // saved with nothing changed: the rule goes on as it was
    engine.setRules([edited])
    assert.equal(engine.feed('BOOT', 2000).length, 0)
    // the pattern is edited on that same object: as far as the new pattern goes nothing has fired
    edited.pattern = 'SHUTDOWN'
    engine.setRules([edited])
    assert.equal(engine.feed('SHUTDOWN', 3000).length, 1)
    assert.equal(engine.feed('SHUTDOWN', 3000).length, 0)
    // and a rule switched off and on again by the same field was not there in between
    edited.enabled = false
    engine.setRules([edited])
    edited.enabled = true
    engine.setRules([edited])
    assert.equal(engine.feed('SHUTDOWN', 4000).length, 1)
})

test('normalizeTriggerRule validates imported rules', () => {
    assert.deepEqual(normalizeTriggerRule({ pattern: 'login:', response: 'admin', cooldownMs: 500, once: true }), {
        enabled: true,
        name: 'login:',
        pattern: 'login:',
        isRegex: false,
        caseSensitive: false,
        action: 'send',
        response: 'admin',
        addNewLine: true,
        cooldownMs: 500,
        once: true,
    })
    assert.equal(normalizeTriggerRule({ pattern: '' }), null)
})
