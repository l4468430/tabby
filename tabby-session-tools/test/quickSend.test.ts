import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    cleanCapturedCommand,
    DEFAULT_QUICK_LINE_DELAY_MS,
    filterQuickCommandsByGroup,
    isMultiLineCommand,
    normalizeQuickCommand,
    quickCommandDelays,
    quickCommandGroups,
    quickCommandPayloads,
    quickCommandPreview,
    suggestedQuickCommandName,
    UNGROUPED_FILTER,
} from '../src/quick/quickSend'

test('single-line quick command honors addNewLine regardless of lineByLine', () => {
    assert.deepEqual(quickCommandPayloads('ls -la', true, false), ['ls -la\r'])
    assert.deepEqual(quickCommandPayloads('ls -la', false, false), ['ls -la'])
    assert.deepEqual(quickCommandPayloads('ls -la', true, true), ['ls -la\r'])
    assert.deepEqual(quickCommandPayloads('ls -la', false, true), ['ls -la'])
})

test('multi-line quick command sends whole or line by line, honoring addNewLine on the last line', () => {
    assert.deepEqual(quickCommandPayloads('cd /tmp\nls\npwd', true, false), ['cd /tmp\rls\rpwd\r'])
    assert.deepEqual(quickCommandPayloads('cd /tmp\nls\npwd', false, false), ['cd /tmp\rls\rpwd'])
    assert.deepEqual(quickCommandPayloads('cd /tmp\nls\npwd', true, true), ['cd /tmp\r', 'ls\r', 'pwd\r'])
    assert.deepEqual(quickCommandPayloads('cd /tmp\nls\npwd', false, true), ['cd /tmp\r', 'ls\r', 'pwd'])
})

test('multi-line line-by-line normalizes CRLF/CR and drops blank lines', () => {
    assert.deepEqual(quickCommandPayloads('a\r\n\r\nb\rc\n\n', true, true), ['a\r', 'b\r', 'c\r'])
    assert.deepEqual(quickCommandPayloads('  \n\t\n', true, true), [])
    assert.equal(isMultiLineCommand('a\nb'), true)
    assert.equal(isMultiLineCommand('a'), false)
})

test('quickCommandDelays uses explicit delay, defaults when omitted, and ignores delay when not lineByLine', () => {
    const payloads = quickCommandPayloads('a\nb\nc', true, true)
    assert.deepEqual(quickCommandDelays(payloads, true, 150), [0, 150, 300])
    assert.deepEqual(quickCommandDelays(payloads, true, undefined), [0, DEFAULT_QUICK_LINE_DELAY_MS, DEFAULT_QUICK_LINE_DELAY_MS * 2])
    assert.deepEqual(quickCommandDelays(payloads, true, 0), [0, 0, 0])
    assert.deepEqual(quickCommandDelays(quickCommandPayloads('a\nb\nc', true, false), false, 150), [0])
})

test('preview collapses multi-line commands onto one line and truncates cleanly', () => {
    assert.equal(quickCommandPreview('cd /var/log\n  \ntail -f syslog'), 'cd /var/log ↵ tail -f syslog')
    assert.equal(quickCommandPreview('abcdefghij', 6), 'abcde…')
    assert.equal(suggestedQuickCommandName('\n  echo hello world  \nsecond'), 'echo hello world')
    assert.equal(suggestedQuickCommandName('echo a very long command name here', 12), 'echo a very…')
})

test('cleanCapturedCommand trims blank edge lines and trims single-line whitespace', () => {
    assert.equal(cleanCapturedCommand('  ls -la  '), 'ls -la')
    assert.equal(cleanCapturedCommand('\n\n  cd /tmp\n  ls -la\n\n'), '  cd /tmp\n  ls -la')
    assert.equal(cleanCapturedCommand('  \n\t  '), '')
})

test('normalizeQuickCommand preserves and validates optional multi-line and scope fields', () => {
    assert.deepEqual(
        normalizeQuickCommand({
            name: 'Deploy',
            command: 'git pull\nnpm test',
            addNewLine: false,
            group: ' Ops ',
            lineByLine: true,
            lineDelayMs: 350,
            scope: 'broadcast',
        }),
        {
            name: 'Deploy',
            command: 'git pull\nnpm test',
            addNewLine: false,
            group: 'Ops',
            lineByLine: true,
            lineDelayMs: 350,
            scope: 'broadcast',
        },
    )
    assert.deepEqual(
        normalizeQuickCommand({
            command: 'uptime',
            scope: 'invalid-scope',
            lineDelayMs: -10,
            lineByLine: 'yes',
        }),
        {
            name: 'uptime',
            command: 'uptime',
            addNewLine: true,
        },
    )
    assert.equal(normalizeQuickCommand({ name: 'empty', command: '' }), null)
    assert.equal(normalizeQuickCommand(null), null)
})

test('quickCommandGroups and filterQuickCommandsByGroup filter by all, ungrouped, or group name', () => {
    const list = [
        { name: 'a', group: undefined },
        { name: 'b', group: 'Ops' },
        { name: 'c', group: ' Dev ' },
        { name: 'd', group: 'Ops' },
    ]
    assert.deepEqual(quickCommandGroups(list), ['Ops', 'Dev'])
    assert.deepEqual(filterQuickCommandsByGroup(list, '').map(x => x.name), ['a', 'b', 'c', 'd'])
    assert.deepEqual(filterQuickCommandsByGroup(list, UNGROUPED_FILTER).map(x => x.name), ['a'])
    assert.deepEqual(filterQuickCommandsByGroup(list, 'Ops').map(x => x.name), ['b', 'd'])
    assert.deepEqual(filterQuickCommandsByGroup(list, 'Dev').map(x => x.name), ['c'])
})
