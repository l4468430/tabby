import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clampZoomLevel, WheelZoomSteps, ZOOM_MAX, ZOOM_MIN } from '../src/api/zoomLevel'

test('the zoom level stays within its limits and rounds', () => {
    assert.equal(clampZoomLevel(3), 3)
    assert.equal(clampZoomLevel(2.6), 3)
    assert.equal(clampZoomLevel(100), ZOOM_MAX)
    assert.equal(clampZoomLevel(-100), ZOOM_MIN)
    assert.equal(clampZoomLevel(Number.NaN), 0)
})

test('a mouse notch is one level: wheel up makes the text larger', () => {
    const steps = new WheelZoomSteps()
    assert.equal(steps.push(-100), 1)
    assert.equal(steps.push(100), -1)
    assert.equal(steps.push(-120), 1)
    assert.equal(steps.push(120), -1)
    assert.equal(steps.push(0), 0)
})

test('a touchpad needs the same movement for a level, however it is split up', () => {
    const steps = new WheelZoomSteps()
    let total = 0
    for (let i = 0; i < 10; i++) {
        total += steps.push(-10)
    }
    assert.equal(total, 1, 'ten small movements make one level')
    assert.equal(steps.push(-90), 0)
    assert.equal(steps.push(-10), 1, 'the next level needs the same movement again')
})

test('changing direction starts a new movement', () => {
    const steps = new WheelZoomSteps()
    assert.equal(steps.push(-60), 0)
    assert.equal(steps.push(60), 0, 'moving back cancels the movement, it does not add to it')
    assert.equal(steps.push(60), -1, 'wheel down makes the text smaller')
})

test('a pause forgets the movement so far', async () => {
    const steps = new WheelZoomSteps()
    assert.equal(steps.push(-60), 0)
    await new Promise(resolve => setTimeout(resolve, 260))
    assert.equal(steps.push(-60), 0, 'the first 60 pixels were forgotten')
    assert.equal(steps.push(-60), 1)
})
