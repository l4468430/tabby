import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fillPlaceholders, findPlaceholders, groupQuickCommands } from '../src/quick/placeholders'
import { compileHighlightRule } from '../src/processing/highlight'

const red = { enabled: true, isRegex: false, caseSensitive: false, foreground: '#ff0000', background: null, bold: false }

test('finds the placeholders of a command, each once, with and without a fallback', () => {
    assert.deepEqual(findPlaceholders('tail -n ${count} ${file} ${file} ${host:localhost}'), [
        { name: 'count', fallback: null },
        { name: 'file', fallback: null },
        { name: 'host', fallback: 'localhost' },
    ])
    assert.deepEqual(findPlaceholders('ls -la'), [])
    assert.deepEqual(findPlaceholders('echo $HOME $USER'), [])
})

test('fills the placeholders and leaves the ones without a value alone', () => {
    assert.equal(fillPlaceholders('tail -n ${count} ${file}', { count: '20' }), 'tail -n 20 ${file}')
    assert.equal(fillPlaceholders('ssh ${user:root}@${host}', { user: '', host: '10.0.0.1' }), 'ssh @10.0.0.1')
    assert.equal(fillPlaceholders('${ a }-${b}', { a: 'A', b: 'B' }), 'A-B')
})

test('groups quick commands: the ones without a group first, then one bucket per group in order', () => {
    const commands = [
        { name: 'a', group: 'Logs' },
        { name: 'b', group: '' },
        { name: 'c' },
        { name: 'd', group: 'Net' },
        { name: 'e', group: 'Logs' },
        { name: 'f', group: '  ' },
    ]
    assert.deepEqual(groupQuickCommands(commands), [
        { group: '', commands: [commands[1], commands[2], commands[5]] },
        { group: 'Logs', commands: [commands[0], commands[4]] },
        { group: 'Net', commands: [commands[3]] },
    ])
})

test('a whole-word rule matches the keyword only when it stands alone', () => {
    const rule = compileHighlightRule({ ...red, pattern: 'error', wholeWord: true })!
    const text = (line: string) => rule.find(line).map(match => line.slice(match.start, match.end))
    // a hyphen does not make a word: "no-error" contains the whole word "error"
    assert.deepEqual(text('error errors errored no-error error.'), ['error', 'error', 'error'])
    assert.deepEqual(text('ERROR: disk error'), ['ERROR', 'error'])
    // the keyword is taken literally
    const literal = compileHighlightRule({ ...red, pattern: 'a.c', wholeWord: true })!
    assert.deepEqual(literal.find('a.c abc').map(match => 'a.c abc'.slice(match.start, match.end)), ['a.c'])
})

test('a whole-word rule around a regular expression keeps the expression', () => {
    const rule = compileHighlightRule({ ...red, pattern: '\\d+ms', isRegex: true, wholeWord: true })!
    const line = 'took 12ms in 120ms, 9ms.'
    assert.deepEqual(rule.find(line).map(match => line.slice(match.start, match.end)), ['12ms', '120ms', '9ms'])
    // a rule that cannot be compiled is left out
    assert.equal(compileHighlightRule({ ...red, pattern: '(', isRegex: true, wholeWord: true }), null)
})
