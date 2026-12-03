import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { TriggerRule } from '../src/api'
import { decodeTriggerResponse, normalizeTriggerRule, TriggerEngine } from '../src/triggers/triggerEngine'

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
