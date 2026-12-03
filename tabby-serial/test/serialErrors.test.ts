import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifySerialOpenError, SERIAL_OPEN_FAILURE_HINTS, SerialOpenError } from '../src/serialErrors'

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

test('every cause except unknown has a hint that names the port', () => {
    for (const [reason, hint] of Object.entries(SERIAL_OPEN_FAILURE_HINTS)) {
        if (reason === 'unknown') {
            assert.equal(hint, null)
        } else {
            assert.match(hint!, /\{port\}/)
        }
    }
})

test('the explained error keeps the cause and the sorted-out reason', () => {
    const cause = new Error('Error: No such file or directory, cannot open /dev/ttyUSB0')
    const error = new SerialOpenError(classifySerialOpenError(cause), '/dev/ttyUSB0 does not exist', cause)
    assert.equal(error.reason, 'missing')
    assert.equal(error.cause, cause)
    assert.equal(error.name, 'SerialOpenError')
    assert.ok(error instanceof Error)
})
