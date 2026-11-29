import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { HighlightRule } from '../src/api'
import { colorToSGR, compileHighlightRule, compileHighlightRules, highlightLine } from '../src/processing/highlight'

const RED = '\x1b[38;2;255;0;0m'

function rule (overrides: Partial<HighlightRule>): NonNullable<ReturnType<typeof compileHighlightRule>> {
    const compiled = compileHighlightRule({
        enabled: true,
        pattern: 'error',
        isRegex: false,
        caseSensitive: false,
        foreground: '#ff0000',
        background: null,
        bold: false,
        ...overrides,
    })
    assert.ok(compiled)
    return compiled
}

const paint = (text: string, sgr: string) => `\x1b[0m${sgr}${text}\x1b[0m`

test('colors every match, ignoring case by default', () => {
    assert.equal(
        highlightLine('An ERROR occurred, no error here', [rule({})]),
        `An ${paint('ERROR', RED)} occurred, no ${paint('error', RED)} here`,
    )
})

test('respects case sensitivity when asked', () => {
    const strict = rule({ caseSensitive: true })
    assert.equal(highlightLine('Error error', [strict]), `Error ${paint('error', RED)}`)
})

test('restores the attributes in effect after a match', () => {
    assert.equal(
        highlightLine('\x1b[32mok \x1b[1;31merror here\x1b[0m and error', [rule({})]),
        `\x1b[32mok \x1b[1;31m${paint('error', RED)}\x1b[32m\x1b[1;31m here\x1b[0m and ${paint('error', RED)}`,
    )
})

test('bold and background go into the same sequence', () => {
    const fancy = rule({ pattern: '\\d+ms', isRegex: true, foreground: 'yellow', background: '#000000', bold: true })
    assert.equal(fancy.sgr, '\x1b[1;38;5;3;48;2;0;0;0m')
    assert.equal(highlightLine('took 250ms', [fancy]), `took ${paint('250ms', fancy.sgr)}`)
})

test('regular expressions are applied with the whole line', () => {
    const ips = rule({ pattern: '\\b\\d+\\.\\d+\\.\\d+\\.\\d+\\b', isRegex: true, caseSensitive: true })
    assert.equal(highlightLine('from 10.0.0.1 to 10.0.0.2', [ips]), `from ${paint('10.0.0.1', ips.sgr)} to ${paint('10.0.0.2', ips.sgr)}`)
})

test('where matches overlap, the one starting first wins, then the longer one', () => {
    const early = rule({ pattern: 'abc' })
    const late = rule({ pattern: 'bcde' })
    assert.equal(highlightLine('abcde', [early, late]), `${paint('abc', early.sgr)}de`)
    const short = rule({ pattern: 'err' })
    const long = rule({ pattern: 'error' })
    assert.equal(highlightLine('error', [short, long]), `${paint('error', long.sgr)}`)
})

test('leaves lines without matches alone', () => {
    assert.equal(highlightLine('nothing to see\n', [rule({})]), 'nothing to see\n')
    assert.equal(highlightLine('anything', []), 'anything')
    assert.equal(highlightLine('', [rule({})]), '')
})

test('ignores disabled, empty and unparsable rules', () => {
    const base: HighlightRule = {
        enabled: true,
        pattern: 'x',
        isRegex: false,
        caseSensitive: false,
        foreground: '#ff0000',
        background: null,
        bold: false,
    }
    assert.deepEqual(compileHighlightRules([
        { ...base, enabled: false },
        { ...base, pattern: '' },
        { ...base, pattern: '(', isRegex: true },
        { ...base, foreground: null, bold: false },
    ]), [])
    assert.equal(compileHighlightRules([base]).length, 1)
})

test('converts colors into SGR parameters', () => {
    assert.equal(colorToSGR('#ff5252', true), '38;2;255;82;82')
    assert.equal(colorToSGR('#F00', false), '48;2;255;0;0')
    assert.equal(colorToSGR('rgb(1, 2, 3)', true), '38;2;1;2;3')
    assert.equal(colorToSGR('200', false), '48;5;200')
    assert.equal(colorToSGR(' Yellow ', true), '38;5;3')
    assert.equal(colorToSGR('', true), null)
    assert.equal(colorToSGR('default', true), null)
    assert.equal(colorToSGR('not-a-color', true), null)
    assert.equal(colorToSGR('999', true), null)
})

test('keeps its bearings with characters outside the ASCII range', () => {
    assert.equal(highlightLine('中文 error and 😀 error', [rule({})]), `中文 ${paint('error', RED)} and 😀 ${paint('error', RED)}`)
})
