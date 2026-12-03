import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    draggedDialogPosition,
    FIND_DIALOG_POSITION_KEY,
    loadDialogPosition,
    saveDialogPosition,
} from '../src/findDialogPosition'

class MemoryStorage {
    private map = new Map<string, string>()
    getItem (key: string): string | null { return this.map.get(key) ?? null }
    setItem (key: string, value: string): void { this.map.set(key, value) }
    removeItem (key: string): void { this.map.delete(key) }
}

test('a drag moves the dialog by the distance the pointer went', () => {
    assert.deepEqual(draggedDialogPosition({ left: 400, top: 42 }, -120, 90, 1280, 800, 430, 32), { left: 280, top: 132 })
})

test('the dialog is not let go above the window, nor so far left that its close button leaves the screen', () => {
    const up = draggedDialogPosition({ left: 400, top: 42 }, 0, -500, 1280, 800, 430, 32)
    assert.equal(up.top, 8)
    const left = draggedDialogPosition({ left: 400, top: 42 }, -5000, 0, 1280, 800, 430, 32)
    assert.equal(left.left, 8 - (430 - 72))
    const right = draggedDialogPosition({ left: 400, top: 42 }, 5000, 0, 1280, 800, 430, 32)
    assert.equal(right.left, 1280 - 72)
    const down = draggedDialogPosition({ left: 400, top: 42 }, 0, 5000, 1280, 800, 430, 32)
    assert.equal(down.top, 800 - 32 - 8)
})

test('a narrow window still leaves somewhere to put it', () => {
    const place = draggedDialogPosition({ left: 0, top: 0 }, 5000, 5000, 300, 200, 430, 32)
    assert.ok(place.left <= 300 - 72 + 0.001 && place.top <= 200 - 32 - 8)
})

test('the place is kept and read back, and one from a bigger window is pulled into a smaller one', () => {
    const storage = new MemoryStorage()
    assert.equal(loadDialogPosition(storage, 1280, 800), null)
    saveDialogPosition(storage, { left: 650, top: 300 })
    assert.deepEqual(loadDialogPosition(storage, 1280, 800), { left: 650, top: 300 })
    assert.deepEqual(loadDialogPosition(storage, 600, 400), { left: 528, top: 300 })
    assert.equal(storage.getItem(FIND_DIALOG_POSITION_KEY), '{"left":650,"top":300}')
})

test('a place that cannot be made out is ignored', () => {
    const storage = new MemoryStorage()
    storage.setItem(FIND_DIALOG_POSITION_KEY, '{broken')
    assert.equal(loadDialogPosition(storage, 1280, 800), null)
    storage.setItem(FIND_DIALOG_POSITION_KEY, '{"left":"x","top":1}')
    assert.equal(loadDialogPosition(storage, 1280, 800), null)
})
