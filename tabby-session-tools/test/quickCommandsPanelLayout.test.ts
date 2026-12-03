import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    clampPanelLayout,
    defaultPanelLayout,
    MIN_PANEL_WIDTH,
    parsePanelLayout,
    TOP_MARGIN,
} from '../src/quick/quickCommandsPanelLayout'

describe('quickCommandsPanelLayout', () => {
    it('places default floating panel near top-right inside viewport', () => {
        const layout = defaultPanelLayout(1280, 900)
        assert.equal(layout.mode, 'floating')
        assert.equal(layout.collapsed, false)
        assert.ok(layout.x > 800)
        assert.ok(layout.x + layout.width <= 1280)
        assert.ok(layout.y >= TOP_MARGIN)
    })

    it('clamps out-of-bounds coordinates and oversized dimensions on narrow windows', () => {
        const clamped = clampPanelLayout({
            mode: 'floating',
            x: 2000,
            y: -50,
            width: 800,
            height: 900,
            dockWidth: 500,
            collapsed: false,
        }, 560, 720)
        assert.ok(clamped.width <= 560 - 24)
        assert.ok(clamped.x >= 12)
        assert.ok(clamped.x + clamped.width <= 560 - 12)
        assert.equal(clamped.y, TOP_MARGIN)
        assert.ok(clamped.dockWidth <= Math.floor(560 * 0.55))
    })

    it('parses valid persisted JSON and recovers from malformed input', () => {
        const saved = JSON.stringify({ mode: 'docked', x: 100, y: 120, width: 320, height: 380, dockWidth: 310, collapsed: true })
        const parsed = parsePanelLayout(saved, 1280, 900)
        assert.equal(parsed.mode, 'docked')
        assert.equal(parsed.dockWidth, 310)
        assert.equal(parsed.collapsed, true)

        const bad = parsePanelLayout('{broken', 1280, 900)
        assert.equal(bad.mode, 'floating')
        assert.ok(bad.width >= MIN_PANEL_WIDTH)
    })
})
