import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FIND_HISTORY_LIMIT, initialQuery, pastLastResult, rememberQuery, resultCounter, tabsToSearch } from '../src/find'

test('a search is past the last result only from the last one downwards, or the first one upwards', () => {
    const state = { resultIndex: 2, resultCount: 5 }
    assert.equal(pastLastResult('down', state), false)
    assert.equal(pastLastResult('up', state), false)
    assert.equal(pastLastResult('down', { resultIndex: 4, resultCount: 5 }), true)
    assert.equal(pastLastResult('up', { resultIndex: 0, resultCount: 5 }), true)
})

test('it is not known to be past anything when no match is being stood on, or too many were found to count', () => {
    for (const unknown of [{ resultCount: 0 }, { resultCount: 5, resultIndex: -1 }, { resultCount: 5 }]) {
        assert.equal(pastLastResult('down', unknown), false)
        assert.equal(pastLastResult('up', unknown), false)
    }
})

test('a search through all tabs starts with the current one, then goes right and round', () => {
    const tabs = ['a', 'b', 'c', 'd']
    assert.deepEqual(tabsToSearch(tabs, 'c', 'down', () => true), ['c', 'd', 'a', 'b'])
    assert.deepEqual(tabsToSearch(tabs, 'd', 'down', () => true), ['d', 'a', 'b', 'c'])
})

test('upwards, it starts with the current one, then goes left', () => {
    const tabs = ['a', 'b', 'c', 'd']
    assert.deepEqual(tabsToSearch(tabs, 'c', 'up', () => true), ['c', 'b', 'a', 'd'])
    assert.deepEqual(tabsToSearch(tabs, 'a', 'up', () => true), ['a', 'd', 'c', 'b'])
})

test('only the tabs that can be searched are listed, the current one included', () => {
    const tabs = ['a', 'b', 'c', 'd']
    const searchable = (tab: string) => tab !== 'b' && tab !== 'd'
    assert.deepEqual(tabsToSearch(tabs, 'c', 'down', searchable), ['c', 'a'])
    assert.deepEqual(tabsToSearch(tabs, 'b', 'up', searchable), ['a', 'c'])
    assert.deepEqual(tabsToSearch([], 'x', 'down', () => true), ['x'])
})

test('a search goes to the top of the history, pushing a repeat up instead of listing it twice', () => {
    let history = rememberQuery([], '  ls -la  ')
    assert.deepEqual(history, ['ls -la'])
    history = rememberQuery(history, 'pwd')
    history = rememberQuery(history, 'ls -la')
    assert.deepEqual(history, ['ls -la', 'pwd'])
})

test('a blank search is not remembered, and the history keeps to its limit', () => {
    assert.deepEqual(rememberQuery(['ls'], '   '), ['ls'])
    const many = Array.from({ length: FIND_HISTORY_LIMIT + 3 }, (_, i) => `q${i}`)
    const history = rememberQuery(many, 'new')
    assert.equal(history.length, FIND_HISTORY_LIMIT)
    assert.deepEqual(history.slice(0, 2), ['new', 'q0'])
    assert.equal(history.includes('q22'), false)
})

test('the dialog starts with the first selected line, else with the last search, else empty', () => {
    assert.equal(initialQuery('  first line\nsecond\n', ['old']), 'first line')
    assert.equal(initialQuery('\n\n  later\n', ['old']), 'later')
    assert.equal(initialQuery('   \n', ['old', 'older']), 'old')
    assert.equal(initialQuery('', []), '')
})

test('the counter shows where the search stands, with a plus when more matches were found than are kept', () => {
    assert.equal(resultCounter({ resultIndex: 2, resultCount: 12 }), '3 / 12')
    assert.equal(resultCounter({ resultIndex: 5, resultCount: 20000, capped: true }), '6 / 20000+')
    assert.equal(resultCounter({ resultCount: 0 }), '0')
    assert.equal(pastLastResult('down', { resultIndex: 19999, resultCount: 20000, capped: true }), false, 'the last kept match is not known to be the last')
})
