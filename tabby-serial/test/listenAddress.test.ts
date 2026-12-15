import assert from 'node:assert/strict'
import { networkInterfaces } from 'os'
import { test } from 'node:test'

import { isListenAddress, lanAddresses, listensBeyondThisMachine } from '../src/listenAddress'

/** What `os.networkInterfaces()` gives on a machine with an Ethernet and a Wi-Fi network */
const FOUND = {
    Ethernet: [
        { address: '192.168.1.23', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:01', internal: false, cidr: '192.168.1.23/24' },
        { address: 'fe80::1%12', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:01', internal: false },
    ],
    'Wi-Fi': [
        { address: '10.0.0.5', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:02', internal: false, cidr: '10.0.0.5/24' },
    ],
    'Loopback Pseudo-Interface 1': [
        { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
        { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', family: 'IPv6', mac: '00:00:00:00:00:00', internal: true },
    ],
}

test('the addresses other machines can reach this one at: IPv4, and not the loopback', () => {
    assert.deepEqual(lanAddresses(FOUND), ['192.168.1.23', '10.0.0.5'])
    assert.deepEqual(lanAddresses({}), [])
    assert.deepEqual(lanAddresses({ Ethernet: undefined }), [])
    // Node gave the family as a number before
    const numbered = { Ethernet: [{ address: '192.168.1.23', netmask: '', family: 4, mac: '', internal: false }] }
    assert.deepEqual(lanAddresses(numbered), ['192.168.1.23'])
})

test('asked for what there is, it says what this machine has: each address once', () => {
    const found = networkInterfaces()
    const addresses = lanAddresses(found)
    for (const entries of Object.values(found)) {
        for (const entry of entries ?? []) {
            if (entry.family === 'IPv4' && !entry.internal) {
                assert.ok(addresses.includes(entry.address), entry.address)
            }
        }
    }
    assert.equal(new Set(addresses).size, addresses.length)
})

test('only this machine reaches a port that listens on the loopback; anything else lets others in', () => {
    assert.equal(listensBeyondThisMachine('127.0.0.1'), false)
    assert.equal(listensBeyondThisMachine('localhost'), false)
    assert.equal(listensBeyondThisMachine('::1'), false)
    assert.equal(listensBeyondThisMachine(' LOCALHOST '), false)
    assert.equal(listensBeyondThisMachine('0.0.0.0'), true)
    assert.equal(listensBeyondThisMachine('::'), true)
    assert.equal(listensBeyondThisMachine('192.168.1.23'), true)
})

test('what was typed can be an address to listen at: a number and dots, a name, or an IPv6 address in brackets', () => {
    assert.equal(isListenAddress('192.168.1.23'), true)
    assert.equal(isListenAddress(' 0.0.0.0 '), true)
    assert.equal(isListenAddress('my-pc.local'), true)
    assert.equal(isListenAddress('[fe80::1]'), true)
    // nothing, or what cannot be an address
    assert.equal(isListenAddress(''), false)
    assert.equal(isListenAddress('   '), false)
    assert.equal(isListenAddress('192.168.1.23:2217'), false)
    assert.equal(isListenAddress('two words'), false)
    assert.equal(isListenAddress('fe80::1'), false)
    assert.equal(isListenAddress('host/path'), false)
})
