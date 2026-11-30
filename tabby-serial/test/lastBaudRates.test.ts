import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BaudRateStorage, loadLastBaudRates, rememberBaudRate } from '../src/lastBaudRates'

const STORAGE_KEY = 'serialLastBaudRates'

function memoryStorage (): BaudRateStorage {
    const data = new Map<string, string>()
    return {
        getItem: key => data.get(key) ?? null,
        setItem: (key, value) => { data.set(key, value) },
    }
}

/** Storage with the given raw contents under the baud rate key */
function storageWith (raw: string): BaudRateStorage {
    const storage = memoryStorage()
    storage.setItem(STORAGE_KEY, raw)
    return storage
}

describe('lastBaudRates', () => {
    it('starts empty when nothing was stored', () => {
        assert.deepEqual(loadLastBaudRates(memoryStorage()), {})
    })

    it('remembers the rate each port was last opened with', () => {
        const storage = memoryStorage()
        rememberBaudRate(storage, 'COM3', 115200)
        rememberBaudRate(storage, 'COM11', 9600)
        assert.deepEqual(loadLastBaudRates(storage), { COM3: 115200, COM11: 9600 })
    })

    it('replaces the rate of a port and keeps the others', () => {
        const storage = memoryStorage()
        rememberBaudRate(storage, 'COM3', 115200)
        rememberBaudRate(storage, 'COM11', 9600)
        rememberBaudRate(storage, 'COM3', 921600)
        assert.deepEqual(loadLastBaudRates(storage), { COM3: 921600, COM11: 9600 })
    })

    it('survives being read back from what was written', () => {
        // What the app sees after a restart: only the serialized form is left
        const first = memoryStorage()
        rememberBaudRate(first, 'COM3', 1500000)
        const second = memoryStorage()
        second.setItem(STORAGE_KEY, first.getItem(STORAGE_KEY)!)
        assert.deepEqual(loadLastBaudRates(second), { COM3: 1500000 })
    })

    it('keeps only entries that are usable rates', () => {
        // e.g. a storage that was edited by hand
        const storage = storageWith(JSON.stringify({ COM3: 115200, COM4: '9600', COM5: 0, COM6: -1, COM7: 1.5 }))
        assert.deepEqual(loadLastBaudRates(storage), { COM3: 115200 })
    })

    it('treats unreadable or non-object contents as empty', () => {
        for (const raw of ['not json', 'null', '123', '"text"', '[115200]']) {
            assert.deepEqual(loadLastBaudRates(storageWith(raw)), {}, raw)
        }
    })

    it('does not record what cannot be used as a rate, or without a port', () => {
        const storage = memoryStorage()
        rememberBaudRate(storage, 'COM3', Number.NaN)
        rememberBaudRate(storage, 'COM3', 0)
        rememberBaudRate(storage, '', 115200)
        assert.deepEqual(loadLastBaudRates(storage), {})
    })

    it('drops unusable entries when recording a new one', () => {
        const storage = storageWith(JSON.stringify({ COM3: 115200, COM4: '9600' }))
        rememberBaudRate(storage, 'COM11', 9600)
        assert.deepEqual(loadLastBaudRates(storage), { COM3: 115200, COM11: 9600 })
    })

    it('stays empty when the storage cannot be read', () => {
        const storage: BaudRateStorage = {
            getItem: () => { throw new Error('SecurityError') },
            setItem: () => assert.fail('reading must not write'),
        }
        assert.deepEqual(loadLastBaudRates(storage), {})
    })
})
