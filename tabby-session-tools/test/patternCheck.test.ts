import assert from 'node:assert/strict'
import { test } from 'node:test'

import { patternProblem } from '../src/patternCheck'

const regex = { isRegex: true }

test('a plain keyword is never a problem, whatever is typed: it is matched as it is', () => {
    for (const pattern of ['(', '[a-', 'C:\\*', 'error(', '*']) {
        assert.equal(patternProblem(pattern, { isRegex: false }), null, pattern)
    }
    assert.equal(patternProblem('', regex), null)
})

test('an expression that parses is no problem, with the flags the engines give it', () => {
    for (const pattern of ['error\\s*:\\s*(\\w+)', '(?<=boot )loader', '^\\d+%', '\\bWARN\\b', '[\\p{L}]+', '/usr/local/bin', '/mnt/c']) {
        assert.equal(patternProblem(pattern, regex), null, pattern)
        assert.equal(patternProblem(pattern, { ...regex, caseSensitive: true }), null, pattern)
        assert.equal(patternProblem(pattern, { ...regex, wholeWord: true }), null, pattern)
    }
})

test('an expression that does not parse is said so, in the engine\'s words, and case makes no difference to that', () => {
    for (const options of [regex, { ...regex, caseSensitive: true }]) {
        const open = patternProblem('(', options)
        assert.equal(open?.kind, 'invalid')
        assert.match(open.reason, /Unterminated group/)
        assert.equal(patternProblem('[a-', options)?.kind, 'invalid')
        assert.equal(patternProblem('(?<name>x', options)?.kind, 'invalid')
    }
})

test('an escape that only the unicode mode refuses is a problem, as the engines read in that mode', () => {
    const problem = patternProblem('\\a+', regex)
    assert.equal(problem?.kind, 'invalid')
})

test('a whole-word expression is judged as the highlighter wraps it', () => {
    // an expression that stands alone is still fine wrapped
    assert.equal(patternProblem('ERROR|FAIL', { ...regex, wholeWord: true }), null)
    assert.equal(patternProblem(')', { ...regex, wholeWord: true })?.kind, 'invalid')
    // a keyword that is not a regular expression is not judged at all
    assert.equal(patternProblem(')', { wholeWord: true }), null)
})

test('an expression written with slashes and flags is picked out, and a path is left alone', () => {
    assert.deepEqual(patternProblem('/error/i', regex), { kind: 'slashes' })
    assert.deepEqual(patternProblem('/^boot/gim', regex), { kind: 'slashes' })
    assert.deepEqual(patternProblem('/a\\/b/su', regex), { kind: 'slashes' })
    // no letters after the closing slash, or letters that are no flags: a path, or a part of one
    for (const pattern of ['/usr/bin', '/dev/ttyUSB0', '/home/x/', '/etc/', 'a/b/c', '/a/b/1']) {
        assert.equal(patternProblem(pattern, regex), null, pattern)
    }
})

test('one that does not parse is told so before it is looked at for slashes', () => {
    assert.equal(patternProblem('/(/i', regex)?.kind, 'invalid')
})
