import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ComposeHistory, KeyValueStorage, MemoryStorage } from '../src/compose/composeHistory'

function recordingStorage (): KeyValueStorage & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
        data,
        get: key => data.get(key) ?? null,
        set: (key, value) => void data.set(key, value),
        remove: key => void data.delete(key),
    }
}

test('starts empty and ignores blank entries', () => {
    const history = new ComposeHistory(new MemoryStorage(), 'k', 10)
    assert.deepEqual(history.entries(), [])
    history.add('   ')
    history.add('')
    assert.deepEqual(history.entries(), [])
})

test('keeps the newest entry first and moves repeats to the top instead of duplicating them', () => {
    const history = new ComposeHistory(new MemoryStorage(), 'k', 10)
    history.add('ls')
    history.add('pwd')
    history.add(' ls ')
    assert.deepEqual(history.entries(), ['ls', 'pwd'])
})

test('keeps at most the configured number of entries', () => {
    const history = new ComposeHistory(new MemoryStorage(), 'k', 2)
    history.add('a')
    history.add('b')
    history.add('c')
    assert.deepEqual(history.entries(), ['c', 'b'])
})

test('a limit of zero turns the history off', () => {
    const history = new ComposeHistory(new MemoryStorage(), 'k', 0)
    history.add('a')
    assert.deepEqual(history.entries(), [])
})

test('a smaller limit trims what is already there', () => {
    const history = new ComposeHistory(new MemoryStorage(), 'k', 5)
    history.add('a')
    history.add('b')
    history.add('c')
    history.setLimit(1)
    assert.deepEqual(history.entries(), ['c'])
})

test('histories on the same storage and key see each other\'s entries', () => {
    const storage = recordingStorage()
    const first = new ComposeHistory(storage, 'k', 10)
    const second = new ComposeHistory(storage, 'k', 10)
    first.add('ls')
    assert.deepEqual(second.entries(), ['ls'])
    second.add('pwd')
    first.add('cd')
    assert.deepEqual(second.entries(), ['cd', 'pwd', 'ls'])
    // an instance that already loaded picks up what another one added
    assert.deepEqual(first.entries(), ['cd', 'pwd', 'ls'])
})

test('histories on different keys do not share entries', () => {
    const storage = recordingStorage()
    new ComposeHistory(storage, 'one', 10).add('ls')
    assert.deepEqual(new ComposeHistory(storage, 'two', 10).entries(), [])
})

test('ignores corrupted or unexpected stored data', () => {
    const storage = recordingStorage()
    storage.set('k', '{not json')
    assert.deepEqual(new ComposeHistory(storage, 'k', 10).entries(), [])
    storage.set('k', JSON.stringify({ a: 1 }))
    assert.deepEqual(new ComposeHistory(storage, 'k', 10).entries(), [])
    storage.set('k', JSON.stringify(['ok', 42, '', null]))
    assert.deepEqual(new ComposeHistory(storage, 'k', 10).entries(), ['ok'])
})

test('clearing removes the stored entries', () => {
    const storage = recordingStorage()
    const history = new ComposeHistory(storage, 'k', 10)
    history.add('ls')
    assert.ok(storage.data.has('k'))
    history.clear()
    assert.equal(storage.data.has('k'), false)
    assert.deepEqual(new ComposeHistory(storage, 'k', 10).entries(), [])
})
