import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    NETWORK_PORT_PREFIX, isNetworkPort, networkFailureOf, networkPortLabel, networkPortName, networkPortOfParts,
    networkPortParts, networkQuickConnect, networkTargetOf, parseNetworkPort, parseSerialAddress, serialPortLabel,
} from '../src/net/networkPort'

test('a port on another machine is written with its prefix, and the address comes out of it', () => {
    assert.deepEqual(parseNetworkPort('rfc2217://192.168.1.10:2217'), { host: '192.168.1.10', port: 2217 })
    assert.deepEqual(parseNetworkPort('RFC2217://dev-board.local:7001'), { host: 'dev-board.local', port: 7001 })
    assert.deepEqual(parseNetworkPort('rfc2217://[fe80::1%eth0]:2217'), { host: 'fe80::1%eth0', port: 2217 })
    assert.deepEqual(parseNetworkPort(` ${NETWORK_PORT_PREFIX}host.example:23 `), { host: 'host.example', port: 23 })
})

test('what is not a port on another machine: a port of this machine, or an address without a port', () => {
    for (const port of ['COM11', '/dev/ttyUSB0', '', null, undefined, 'rfc2217://', 'rfc2217://host', 'rfc2217://host:', 'rfc2217://host:0', 'rfc2217://host:70000', 'rfc2217://:2217', 'rfc2217://a b:2217', 'rfc2217://host:x']) {
        assert.equal(parseNetworkPort(port), null, String(port))
    }
})

test('an address is a host and a port; an IPv6 address is in brackets', () => {
    assert.deepEqual(parseSerialAddress('192.168.1.10:2217'), { host: '192.168.1.10', port: 2217 })
    assert.deepEqual(parseSerialAddress('[::1]:2217'), { host: '::1', port: 2217 })
    assert.equal(parseSerialAddress('192.168.1.10'), null)
    assert.equal(parseSerialAddress('192.168.1.10:'), null)
    assert.equal(parseSerialAddress('::1:2217'), null)
    assert.equal(parseSerialAddress('a:b:c'), null)
})

test('a target goes into a port name and back, and comes out as it is shown', () => {
    for (const target of [{ host: '192.168.1.10', port: 2217 }, { host: '::1', port: 7000 }, { host: 'dev-board.local', port: 23 }]) {
        const name = networkPortName(target)
        assert.equal(isNetworkPort(name), true)
        assert.deepEqual(parseNetworkPort(name), target)
        assert.equal(networkPortLabel(name), networkPortName(target).slice(NETWORK_PORT_PREFIX.length))
    }
    assert.equal(networkPortName({ host: '::1', port: 7000 }), 'rfc2217://[::1]:7000')
    assert.equal(networkPortLabel('COM11'), null)
    assert.equal(isNetworkPort('COM11'), false)
    // written as far as it goes, it is shown as far as it goes
    assert.equal(networkPortLabel('rfc2217://'), '')
    assert.equal(networkPortLabel('rfc2217://nas'), 'nas')
})

test('a port is shown as its address when it is on another machine, and as its name otherwise', () => {
    assert.equal(serialPortLabel('rfc2217://192.168.1.10:2217'), '192.168.1.10:2217')
    assert.equal(serialPortLabel('rfc2217://[::1]:2217'), '[::1]:2217')
    assert.equal(serialPortLabel('COM11'), 'COM11')
    assert.equal(serialPortLabel(''), '')
    assert.equal(serialPortLabel(null), null)
})

test('what is typed in the picker names a port on another machine with its prefix, a dot in the host, or brackets', () => {
    assert.deepEqual(networkTargetOf('rfc2217://192.168.1.10:2217'), { host: '192.168.1.10', port: 2217 })
    assert.deepEqual(networkTargetOf(' 192.168.1.10:2217 '), { host: '192.168.1.10', port: 2217 })
    assert.deepEqual(networkTargetOf('[::1]:2217'), { host: '::1', port: 2217 })
    assert.deepEqual(networkTargetOf('nas.lan:7001'), { host: 'nas.lan', port: 7001 })
})

test('a port of this machine with a baud rate is not taken for an address', () => {
    for (const query of ['ttyUSB0:9600', 'COM11:115200', '/dev/ttyUSB0:115200', 'myserver:2217', 'rfc2217://', '192.168.1.10']) {
        assert.equal(networkTargetOf(query), null, query)
    }
})

test('a quick connect says the baud rate after an @, for a port on another machine', () => {
    assert.deepEqual(networkQuickConnect('rfc2217://192.168.1.10:2217@9600'), { target: { host: '192.168.1.10', port: 2217 }, baudrate: 9600 })
    assert.deepEqual(networkQuickConnect('rfc2217://192.168.1.10:2217@none'), { target: { host: '192.168.1.10', port: 2217 }, baudrate: null })
    assert.deepEqual(networkQuickConnect('192.168.1.10:2217'), { target: { host: '192.168.1.10', port: 2217 }, baudrate: null })
    assert.equal(networkQuickConnect('rfc2217://@9600'), null)
    assert.equal(networkQuickConnect('ttyUSB0:9600'), null)
})

test('the editor has the host and the port as they are written, half-way through typing too', () => {
    assert.deepEqual(networkPortParts('rfc2217://192.168.1.10:2217'), { host: '192.168.1.10', port: '2217' })
    assert.deepEqual(networkPortParts('rfc2217://[fe80::1%eth0]:2217'), { host: 'fe80::1%eth0', port: '2217' })
    assert.deepEqual(networkPortParts('rfc2217://'), { host: '', port: '' })
    assert.deepEqual(networkPortParts('rfc2217://nas'), { host: 'nas', port: '' })
    assert.deepEqual(networkPortParts('rfc2217://nas:'), { host: 'nas', port: '' })
    // written as far as it goes
    assert.deepEqual(networkPortParts('rfc2217://a b:'), { host: 'a b', port: '' })
    assert.equal(networkPortParts('COM11'), null)
    assert.equal(networkPortParts(null), null)

    // and goes back together, with the brackets only where the address needs them
    assert.equal(networkPortOfParts('192.168.1.10', '2217'), 'rfc2217://192.168.1.10:2217')
    assert.equal(networkPortOfParts(' nas ', 7001), 'rfc2217://nas:7001')
    assert.equal(networkPortOfParts('fe80::1%eth0', 2217), 'rfc2217://[fe80::1%eth0]:2217')
    assert.equal(networkPortOfParts('[fe80::1]', '2217'), 'rfc2217://[fe80::1]:2217')
    // what is no port yet is written as it comes, and names no port until it is one
    assert.equal(parseNetworkPort(networkPortOfParts('nas', '')), null)
    assert.deepEqual(parseNetworkPort(networkPortOfParts('nas', '7001')), { host: 'nas', port: 7001 })
})

test('why a connection did not come about, from the code the system gave for it', () => {
    assert.equal(networkFailureOf('ECONNREFUSED'), 'refused')
    assert.equal(networkFailureOf('ETIMEDOUT'), 'timeout')
    assert.equal(networkFailureOf('ENOTFOUND'), 'host')
    assert.equal(networkFailureOf('EAI_AGAIN'), 'host')
    assert.equal(networkFailureOf('EHOSTUNREACH'), 'unreachable')
    assert.equal(networkFailureOf('ENETUNREACH'), 'unreachable')
    // reset by the other end, and whatever else: the connection is gone
    assert.equal(networkFailureOf('ECONNRESET'), 'closed')
    assert.equal(networkFailureOf(undefined), 'closed')
})
