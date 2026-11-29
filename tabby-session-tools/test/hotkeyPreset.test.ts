import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    applyPreset,
    boundHotkeys,
    hasPresetBackup,
    planPreset,
    readHotkey,
    undoPreset,
    writeHotkey,
    XSHELL_PRESET,
} from '../src/hotkeyPreset'

// the module keeps its undo data in localStorage; node has none
const store = new Map<string, string>()
;(globalThis as any).window = {
    localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
    },
}

/** The Linux defaults that matter here, as Tabby's config would hold them */
function defaults () {
    return {
        'new-tab': 'Ctrl-Shift-T',
        'profile-selector': 'Ctrl-Shift-E',
        'close-tab': 'Ctrl-Shift-W',
        'next-tab': ['Ctrl-Shift-Right', 'Ctrl-Tab'],
        'previous-tab': ['Ctrl-Shift-Left', 'Ctrl-Shift-Tab'],
        'tab-1': 'Alt-1',
        'rename-tab': 'Ctrl-Shift-R',
        'reconnect-tab': [],
        'copy': 'Ctrl-Shift-C',
        'paste': ['Ctrl-Shift-V', 'Shift-Insert'],
        'new-window': 'Ctrl-Shift-N',
        'toggle-fullscreen': 'F11',
        profile: { __nonStructural: true },
        'session-tools': { __nonStructural: true, 'focus-compose-bar': [], 'toggle-logging': [] },
    }
}

const configWith = (hotkeys: any) => ({ store: { hotkeys } })

test('reads hotkeys by their dotted id, at the top level and inside groups', () => {
    const hotkeys = defaults()
    assert.equal(readHotkey(hotkeys, 'new-tab'), 'Ctrl-Shift-T')
    assert.deepEqual(readHotkey(hotkeys, 'next-tab'), ['Ctrl-Shift-Right', 'Ctrl-Tab'])
    assert.deepEqual(readHotkey(hotkeys, 'session-tools.focus-compose-bar'), [])
    assert.equal(readHotkey(hotkeys, 'nothing-here'), undefined)
    assert.equal(readHotkey(hotkeys, 'nope.nope'), undefined)
})

test('writes hotkeys, creating groups on the way, and unbinds with undefined', () => {
    const hotkeys: any = {}
    writeHotkey(hotkeys, 'copy', 'Ctrl-Insert')
    writeHotkey(hotkeys, 'session-tools.toggle-highlight', ['Ctrl-Alt-H'])
    assert.deepEqual(hotkeys, { copy: 'Ctrl-Insert', 'session-tools': { 'toggle-highlight': ['Ctrl-Alt-H'] } })
    writeHotkey(hotkeys, 'session-tools.toggle-highlight', undefined)
    assert.deepEqual(hotkeys, { copy: 'Ctrl-Insert', 'session-tools': {} })
})

test('lists every hotkey that is bound, skipping empty ones and plain values', () => {
    const bound = boundHotkeys(defaults())
    const ids = bound.map(x => x.id)
    assert.ok(ids.includes('next-tab'))
    assert.ok(ids.includes('session-tools.focus-compose-bar') === false)
    assert.ok(ids.includes('__nonStructural') === false)
    const next = bound.find(x => x.id === 'next-tab')!
    assert.deepEqual(next.alternatives, [['Ctrl-Shift-Right'], ['Ctrl-Tab']])
})

test('the scheme lists Xshell keys for Tabby actions and leaves already matching ones alone', () => {
    const plan = planPreset(configWith(defaults()))
    const reconnect = plan.rows.find(row => row.id === 'reconnect-tab' && !row.unchanged)!
    assert.deepEqual(reconnect.after, ['Ctrl-Shift-R'])
    // Tabby's rename-tab uses Ctrl-Shift-R: it has to give it up
    assert.deepEqual(plan.displaced.map(x => x.id), ['rename-tab'])
    // close-tab keeps Tabby's own key next to the Xshell key
    const close = plan.rows.find(row => row.id === 'close-tab')!
    assert.deepEqual(close.after, [['Ctrl-Shift-W'], ['Ctrl-Shift-F4']])
    // tab switching is already the same in both
    assert.equal(plan.rows.find(row => row.id === 'tab-1')!.unchanged, true)
})

test('every row names a Tabby hotkey and keys, and rows that change something never repeat an id', () => {
    for (const row of XSHELL_PRESET) {
        assert.ok(row.id.length > 0 && row.action.length > 0, row.id)
        assert.ok(row.xshell.length > 0)
        if (!row.unchanged) {
            assert.ok(row.strokes?.length, row.id)
        }
    }
    const changed = XSHELL_PRESET.filter(row => !row.unchanged).map(row => `${row.id}:${row.xshell}`)
    assert.equal(new Set(changed).size, changed.length)
})

test('applying binds the Xshell keys, unbinds what they clash with, and undo restores it all', () => {
    store.clear()
    const before = JSON.parse(JSON.stringify(defaults()))
    const config = configWith(defaults())
    const plan = planPreset(config)

    applyPreset(config, plan)
    const hotkeys = config.store.hotkeys
    assert.deepEqual(readHotkey(hotkeys, 'reconnect-tab'), ['Ctrl-Shift-R'])
    assert.equal(readHotkey(hotkeys, 'rename-tab'), undefined)
    assert.deepEqual(readHotkey(hotkeys, 'profile-selector'), [['Ctrl-Shift-E'], ['Alt-O']])
    assert.deepEqual(readHotkey(hotkeys, 'session-tools.focus-compose-bar'), ['Alt-I'])
    assert.equal(hasPresetBackup(), true)

    const restored = undoPreset(config)
    assert.equal(restored > 10, true)
    assert.deepEqual(JSON.parse(JSON.stringify(hotkeys)), before)
    assert.equal(hasPresetBackup(), false)
    // nothing to undo a second time
    assert.equal(undoPreset(config), 0)
})

test('a key that nobody else uses displaces nothing', () => {
    const hotkeys = defaults()
    hotkeys['rename-tab'] = []
    const plan = planPreset(configWith(hotkeys))
    assert.deepEqual(plan.displaced, [])
})
