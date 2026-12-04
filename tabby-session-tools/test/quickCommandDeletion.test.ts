import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { QuickCommand } from '../src/api'
import { withoutQuickCommands } from '../src/quick/quickCommandList'
import {
    everyQuickCommandSelected,
    forgetUnlistedQuickCommands,
    pickedQuickCommands,
    pickQuickCommands,
    quickCommandSelected,
    toggleQuickCommandSelected,
} from '../src/quick/quickCommandSelection'

const command = (overrides: Partial<QuickCommand> = {}): QuickCommand => ({ name: 'ls', command: 'ls -la', addNewLine: true, ...overrides })

test('several quick commands come out of the list every session has at once, the others keeping their order, and the profile list stays as it is', () => {
    const global = [command({ name: 'a' }), command({ name: 'b' }), command({ name: 'c' }), command({ name: 'd' })]
    const own = [command({ name: 'own' })]
    // copies, as a panel lists them: the same by what they hold
    const { global: next, own: nextOwn, removed } = withoutQuickCommands(global, own, [command({ name: 'd' }), command({ name: 'b' })])
    assert.equal(removed, 2)
    assert.deepEqual(next.map(x => x.name), ['a', 'c'])
    assert.equal(nextOwn, own)
    // the lists given are left as they were
    assert.deepEqual(global.map(x => x.name), ['a', 'b', 'c', 'd'])
})

test('quick commands kept by a profile come out of its own list, the list every session has staying as it is', () => {
    const global = [command({ name: 'a' })]
    const own = [command({ name: 'own 1' }), command({ name: 'own 2' }), command({ name: 'own 3' })]
    const { global: next, own: nextOwn, removed } = withoutQuickCommands(global, own, [command({ name: 'own 2' })])
    assert.equal(removed, 1)
    assert.equal(next, global)
    assert.deepEqual(nextOwn.map(x => x.name), ['own 1', 'own 3'])
})

test('a quick command that is in both lists goes out of the list every session has first, as with one deleted at a time', () => {
    const global = [command({ name: 'same' }), command({ name: 'after' })]
    const own = [command({ name: 'same' })]
    // picked out once: the one every session has goes, the profile keeps its own
    const once = withoutQuickCommands(global, own, [command({ name: 'same' })])
    assert.equal(once.removed, 1)
    assert.deepEqual(once.global.map(x => x.name), ['after'])
    assert.equal(once.own, own)
    // the same listed twice, once out of each list, and picked out twice: both go
    const twice = withoutQuickCommands(global, own, [command({ name: 'same' }), command({ name: 'same' })])
    assert.equal(twice.removed, 2)
    assert.deepEqual(twice.global.map(x => x.name), ['after'])
    assert.deepEqual(twice.own, [])
})

test('a quick command that is kept nowhere is passed over, and nothing being taken out gives the very lists back', () => {
    const global = [command({ name: 'a' })]
    const own = [command({ name: 'own' })]
    const none = withoutQuickCommands(global, own, [command({ name: 'gone already' })])
    assert.equal(none.removed, 0)
    assert.equal(none.global, global)
    assert.equal(none.own, own)
    assert.deepEqual(withoutQuickCommands(global, own, []), { global, own, removed: 0 })
    // one that is there goes, beside one that is not
    assert.deepEqual(withoutQuickCommands(global, own, [command({ name: 'nowhere' }), command({ name: 'a' })]).removed, 1)
})

test('a click picks a quick command out and the next unpicks it; two that hold the same are picked out together', () => {
    const selection = new Set<string>()
    const listed = command({ name: 'status' })
    assert.equal(quickCommandSelected(selection, listed), false)
    assert.equal(toggleQuickCommandSelected(selection, listed), true)
    // a copy, as the settings hand out: picked out too
    assert.equal(quickCommandSelected(selection, command({ name: 'status' })), true)
    assert.equal(quickCommandSelected(selection, command({ name: 'status', command: 'other' })), false)
    assert.equal(toggleQuickCommandSelected(selection, command({ name: 'status' })), false)
    assert.equal(selection.size, 0)
})

test('what is picked out is counted and told apart by what it holds; none is picked out in an empty list', () => {
    const selection = new Set<string>()
    const list = [command({ name: 'a' }), command({ name: 'b' }), command({ name: 'c' })]
    assert.equal(everyQuickCommandSelected(selection, list), false)
    toggleQuickCommandSelected(selection, list[1])
    assert.deepEqual(pickedQuickCommands(selection, list).map(x => x.name), ['b'])
    assert.equal(everyQuickCommandSelected(selection, list), false)
    // the commands picked out that are not in the list are left out of it
    toggleQuickCommandSelected(selection, command({ name: 'elsewhere' }))
    assert.deepEqual(pickedQuickCommands(selection, list).map(x => x.name), ['b'])
    pickQuickCommands(selection, list, true)
    assert.equal(everyQuickCommandSelected(selection, list), true)
    // everything picked out, with nothing to pick it in
    assert.equal(everyQuickCommandSelected(selection, []), false)
})

test('"select all" goes over the list as it stands, a filter\'s say, and leaves what is picked out beside it', () => {
    const selection = new Set<string>()
    const all = [command({ name: 'wifi 1' }), command({ name: 'wifi 2' }), command({ name: 'disk' })]
    const shown = all.slice(0, 2)
    pickQuickCommands(selection, shown, true)
    assert.deepEqual(pickedQuickCommands(selection, all).map(x => x.name), ['wifi 1', 'wifi 2'])
    assert.equal(everyQuickCommandSelected(selection, shown), true)
    // one picked out that the list does not show stays picked out when the shown ones are unpicked
    toggleQuickCommandSelected(selection, all[2])
    pickQuickCommands(selection, shown, false)
    assert.deepEqual(pickedQuickCommands(selection, all).map(x => x.name), ['disk'])
})

test('what is picked out is forgotten once it is no longer listed, as after a deletion or a change of session', () => {
    const selection = new Set<string>()
    const list = [command({ name: 'a' }), command({ name: 'b' }), command({ name: 'c' })]
    pickQuickCommands(selection, list, true)
    // a and c are deleted
    assert.equal(forgetUnlistedQuickCommands(selection, [command({ name: 'b' })]), true)
    assert.deepEqual(pickedQuickCommands(selection, list).map(x => x.name), ['b'])
    // nothing left to forget
    assert.equal(forgetUnlistedQuickCommands(selection, [command({ name: 'b' })]), false)
    // every command gone, as with a session that has none
    assert.equal(forgetUnlistedQuickCommands(selection, []), true)
    assert.equal(selection.size, 0)
    assert.equal(forgetUnlistedQuickCommands(selection, []), false)
})
