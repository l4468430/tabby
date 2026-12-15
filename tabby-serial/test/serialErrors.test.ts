import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    classifySerialOpenError, isNetworkFailure, NETWORK_OPEN_FAILURE_HINTS, sameSerialPort, SERIAL_OPEN_FAILURE_HINTS,
    SerialOpenError,
} from '../src/serialErrors'

test('tells missing, busy, denied and broken ports apart from the driver\'s text', () => {
    assert.equal(classifySerialOpenError(new Error('Error: No such file or directory, cannot open /dev/ttyUSB0')), 'missing')
    assert.equal(classifySerialOpenError(new Error('Error ENOENT Cannot open /dev/ttyUSB0')), 'missing')
    assert.equal(classifySerialOpenError(new Error('Error: Device or resource busy, cannot open /dev/ttyUSB0')), 'busy')
    assert.equal(classifySerialOpenError(new Error('Error Resource busy Cannot lock port')), 'busy')
    assert.equal(classifySerialOpenError(new Error('Error: Permission denied, cannot open /dev/ttyUSB0')), 'denied')
    assert.equal(classifySerialOpenError(Object.assign(new Error('open failed'), { code: 'EACCES' })), 'denied')
    assert.equal(classifySerialOpenError(new Error('Error: Input/output error, cannot open /dev/ttyUSB0')), 'io')
    assert.equal(classifySerialOpenError(new Error('Opening COM5: File not found')), 'missing')
    assert.equal(classifySerialOpenError(new Error('The system cannot find the file specified')), 'missing')
    assert.equal(classifySerialOpenError(new Error('Opening COM5: Access denied')), 'denied')
    assert.equal(classifySerialOpenError(new Error('Access is denied')), 'denied')
    assert.equal(classifySerialOpenError(new Error('something else')), 'unknown')
    assert.equal(classifySerialOpenError('No such file or directory'), 'missing')
    assert.equal(classifySerialOpenError(undefined), 'unknown')
})

test('on Windows, access denied on a port that exists means the port is in use', () => {
    const busyOnWindows = new Error('Opening COM11: Permission denied')
    assert.equal(classifySerialOpenError(busyOnWindows, true, true), 'busy')
    // without knowing whether the port is there, nothing is assumed
    assert.equal(classifySerialOpenError(busyOnWindows, null, true), 'denied')
    // a port that is not there is a different story, as is the same text on another system
    assert.equal(classifySerialOpenError(busyOnWindows, false, true), 'denied')
    assert.equal(classifySerialOpenError(busyOnWindows, true, false), 'denied')
    // other causes are not touched by the port list
    assert.equal(classifySerialOpenError(new Error('Opening COM11: File not found'), true, true), 'missing')
})

test('COM port names match however Windows spells them', () => {
    assert.equal(sameSerialPort('COM11', 'COM11'), true)
    assert.equal(sameSerialPort('\\\\.\\COM11', 'com11'), true)
    assert.equal(sameSerialPort('COM1', 'COM11'), false)
    assert.equal(sameSerialPort('COM11', '/dev/ttyUSB0'), false)
    assert.equal(sameSerialPort('', 'COM11'), false)
    assert.equal(sameSerialPort(null, 'COM11'), false)
})

test('every cause except unknown has a hint that names the port', () => {
    for (const [reason, hint] of Object.entries(SERIAL_OPEN_FAILURE_HINTS)) {
        if (reason === 'unknown') {
            assert.equal(hint, null)
        } else {
            assert.match(hint!, /\{port\}/)
        }
    }
})

test('the causes of a port on another machine are told from those of one of this machine', () => {
    assert.equal(isNetworkFailure('refused'), true)
    assert.equal(isNetworkFailure('word'), true)
    assert.equal(isNetworkFailure('missing'), false)
    assert.equal(isNetworkFailure('unknown'), false)
    // each says what to do about it, and what is said of a port of this machine says nothing of another
    assert.deepEqual(Object.keys(NETWORK_OPEN_FAILURE_HINTS).sort(), ['closed', 'host', 'refused', 'rejected', 'timeout', 'unreachable', 'unsupported', 'word'])
    assert.match(NETWORK_OPEN_FAILURE_HINTS.refused, /Nothing listens there/)
    assert.match(NETWORK_OPEN_FAILURE_HINTS.word, /word/)
})

test('the explained error keeps the cause and the sorted-out reason', () => {
    const cause = new Error('Error: No such file or directory, cannot open /dev/ttyUSB0')
    const error = new SerialOpenError(classifySerialOpenError(cause), '/dev/ttyUSB0 does not exist', cause)
    assert.equal(error.reason, 'missing')
    assert.equal(error.cause, cause)
    assert.equal(error.name, 'SerialOpenError')
    assert.ok(error instanceof Error)
})
