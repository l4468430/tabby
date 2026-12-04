import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { QuickCommand } from '../src/api'
import { locateQuickCommand, moveAt, quickCommandKey } from '../src/quick/quickCommandList'

const command = (overrides: Partial<QuickCommand> = {}): QuickCommand => ({ name: 'ls', command: 'ls -la', addNewLine: true, ...overrides })

test('a quick command is told by what it holds, not by which object it is, as the settings hand out new objects each time', () => {
    assert.equal(quickCommandKey(command()), quickCommandKey(command()))
    assert.notEqual(quickCommandKey(command()), quickCommandKey(command({ group: 'files' })))
    // what is left out and what is set to nothing count the same
    assert.equal(quickCommandKey(command({ group: undefined })), quickCommandKey(command()))
})

test('a quick command as listed is found in the list every session has, or in the profile own, at its place there', () => {
    const global = [command({ name: 'a' }), command({ name: 'b' }), command({ name: 'c' })]
    const own = [command({ name: 'own 1' }), command({ name: 'own 2' })]
    // a copy, as a list shows it: the same by what it holds
    assert.deepEqual(locateQuickCommand(global, own, command({ name: 'b' })), { owner: 'global', index: 1 })
    assert.deepEqual(locateQuickCommand(global, own, { ...own[1] }), { owner: 'profile', index: 1 })
    assert.equal(locateQuickCommand(global, own, command({ name: 'nowhere' })), null)
    // one that is in both lists counts as the one every session has, which comes first in a list
    const same = command({ name: 'same' })
    assert.deepEqual(locateQuickCommand([same], [command({ name: 'same' })], command({ name: 'same' })), { owner: 'global', index: 0 })
})

test('what stands at a place moves up or down, as far as the list allows, and not at all past its ends', () => {
    const list = ['a', 'b', 'c', 'd']
    assert.deepEqual(moveAt(list, 2, -1), ['a', 'c', 'b', 'd'])
    assert.deepEqual(moveAt(list, 1, 1), ['a', 'c', 'b', 'd'])
    // several places at once
    assert.deepEqual(moveAt(list, 0, 3), ['b', 'c', 'd', 'a'])
    // held at the ends
    assert.deepEqual(moveAt(list, 0, -1), list)
    assert.deepEqual(moveAt(list, 3, 1), list)
    // nothing asked, a place outside the list, or an empty list: the list itself, unmoved
    const same = moveAt(list, 1, 0)
    assert.equal(same, list)
    assert.equal(moveAt(list, 9, 1), list)
    assert.equal(moveAt(list, -1, -1), list)
    assert.deepEqual(moveAt([], 0, 1), [])
    // the list given is not changed
    assert.deepEqual(list, ['a', 'b', 'c', 'd'])
})
