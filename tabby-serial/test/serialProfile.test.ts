import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    NETWORK_PORT_EMPTY, NETWORK_TEMPLATE_ID, networkProfileFor, networkQuickConnectString, profileIsNetwork,
    QUICK_CONNECT_BAUD,
} from '../src/serialProfile'

test('a profile is of a port on another machine when its port says so, or when it is the one such profiles are made from', () => {
    assert.equal(profileIsNetwork('serial:abc', 'rfc2217://192.168.1.10:2217'), true)
    assert.equal(profileIsNetwork(undefined, 'RFC2217://nas:7001'), true)
    // written as far as it goes
    assert.equal(profileIsNetwork('x', NETWORK_PORT_EMPTY), true)
    assert.equal(profileIsNetwork(NETWORK_TEMPLATE_ID, null), true)
    assert.equal(profileIsNetwork(NETWORK_TEMPLATE_ID, ''), true)

    assert.equal(profileIsNetwork('serial:template', null), false)
    assert.equal(profileIsNetwork('serial:port-COM11', 'COM11'), false)
    assert.equal(profileIsNetwork(undefined, '/dev/ttyUSB0'), false)
    assert.equal(profileIsNetwork(undefined, ''), false)
})

test('what is typed in the quick connect opens a port on another machine when it names one, with the rate after an @ or the usual one', () => {
    assert.deepEqual(networkProfileFor('rfc2217://192.168.1.10:2217@9600'), { port: 'rfc2217://192.168.1.10:2217', baudrate: 9600 })
    assert.deepEqual(networkProfileFor('192.168.1.10:2217'), { port: 'rfc2217://192.168.1.10:2217', baudrate: QUICK_CONNECT_BAUD })
    assert.deepEqual(networkProfileFor(' nas.lan:7001 '), { port: 'rfc2217://nas.lan:7001', baudrate: 115200 })
    assert.equal(networkProfileFor('ttyUSB0:9600'), null)
    assert.equal(networkProfileFor('COM11'), null)
    assert.equal(networkProfileFor('rfc2217://'), null)
})

test('the quick connect string of a profile of a port on another machine names the port with its writing, and the rate only where it is not the usual', () => {
    assert.equal(networkQuickConnectString('rfc2217://192.168.1.10:2217', 115200), 'rfc2217://192.168.1.10:2217')
    assert.equal(networkQuickConnectString('rfc2217://192.168.1.10:2217', 9600), 'rfc2217://192.168.1.10:2217@9600')
    assert.equal(networkQuickConnectString('rfc2217://[fe80::1%eth0]:2217', null), 'rfc2217://[fe80::1%eth0]:2217')
    assert.equal(networkQuickConnectString('COM11', 9600), null)
    assert.equal(networkQuickConnectString(null, null), null)
    // what it writes is read back as the same port
    for (const [port, rate] of [['rfc2217://192.168.1.10:2217', 9600], ['rfc2217://nas:7001', 115200]] as const) {
        assert.deepEqual(networkProfileFor(networkQuickConnectString(port, rate)!), { port, baudrate: rate })
    }
})
