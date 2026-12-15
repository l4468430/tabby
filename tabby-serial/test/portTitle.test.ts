import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { describeSerialPort, serialPortTitle } from '../src/portTitle'

describe('serialPortTitle', () => {
    it('is the bare port without a baud rate', () => {
        assert.equal(serialPortTitle('COM11', null), 'COM11')
        assert.equal(serialPortTitle('/dev/ttyUSB0', undefined), '/dev/ttyUSB0')
    })

    it('adds the baud rate once one is chosen', () => {
        assert.equal(serialPortTitle('COM11', 115200), 'COM11 @ 115200')
        assert.equal(serialPortTitle('/dev/ttyUSB0', 9600), '/dev/ttyUSB0 @ 9600')
    })

    it('never shows the driver description in place of the port', () => {
        assert.equal(serialPortTitle('', 115200), '')
        assert.equal(serialPortTitle(null, null), '')
        assert.equal(serialPortTitle('  ', 115200), '')
    })

    it('names a port on another machine by its address, without the writing that tells it apart', () => {
        assert.equal(serialPortTitle('rfc2217://192.168.1.10:2217', 115200), '192.168.1.10:2217 @ 115200')
        assert.equal(serialPortTitle('rfc2217://[fe80::1%eth0]:2217', null), '[fe80::1%eth0]:2217')
        assert.equal(serialPortTitle('RFC2217://nas.lan:7001', 9600), 'nas.lan:7001 @ 9600')
    })
})

describe('describeSerialPort', () => {
    it('keeps the manufacturer and drops the Windows device instance path', () => {
        assert.equal(describeSerialPort('Prolific', '7&24E76EFA&0&3'), 'Prolific')
        assert.equal(describeSerialPort('wch.cn', '7&37A11F9F&0&1'), 'wch.cn')
        assert.equal(describeSerialPort('Microsoft', undefined), 'Microsoft')
    })

    it('keeps a real serial number next to the manufacturer', () => {
        assert.equal(describeSerialPort('Silicon Labs', '0001'), 'Silicon Labs 0001')
    })

    it('gives nothing for a port without any description', () => {
        assert.equal(describeSerialPort(undefined, undefined), undefined)
        assert.equal(describeSerialPort('', ''), undefined)
        assert.equal(describeSerialPort(null, '7&24E76EFA&0&3'), undefined)
    })
})
